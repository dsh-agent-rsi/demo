"""DSH Agent RSI thin subclass of Harbor's official DeepSeekHarness adapter.

Extends ``harbor.agents.installed.deepseek_harness.DeepSeekHarness`` without
duplicating Node.js/DSH installation, provider routing, error classification,
or ATIF trajectory generation. Adds only the RSI experiment capabilities
missing from the upstream adapter:

1. System prompt injection via DSH's Cordis ``systemPrompt`` service
   (``replay:variant-system``, order 10300) rather than mutating user prompts.
2. Safe L3 candidate Cordis patch merging with a protected-ID deny list so
   candidate patches cannot override Harbor's inference route, API credentials,
   or telemetry isolation.
3. Optional hard step limits (``max_steps`` / ``max_tree_steps``) enforced via
   ``agent/pre-step`` and exported to ``dsh-rsi-runtime.json``.
"""

from __future__ import annotations

import contextlib
import os
import re
import shlex
import subprocess
import uuid
from collections.abc import Mapping
from pathlib import Path, PurePosixPath
from typing import ClassVar, override

import yaml
from pydantic import Field

from harbor.agents.installed.base import AgentAuthenticationError, with_prompt_template
from harbor.agents.installed.deepseek_harness import (
    _NODE_PATH_PREFIX,
    DeepSeekHarness,
    DeepSeekHarnessOptions,
)
from harbor.environments.base import BaseEnvironment, ExecResult
from harbor.models.agent.context import AgentContext

_PLUGIN_SOURCE_PATH = Path(__file__).resolve().parent / "dsh_rsi_cordis_plugin.mjs"
_RUNTIME_SUMMARY_FILENAME = "dsh-rsi-runtime.json"
_REMOTE_CA_BUNDLE_PATH = "/installed-agent/host-ca-certificates.crt"
_WIN_ABS_RE = re.compile(r"^[A-Za-z]:/")

PatchEntry = dict[str, object]

PROTECTED_PATCH_IDS: frozenset[str] = frozenset(
    (
        "llm-pi-ai",
        "agent-default-model",
        "llm-deepseek",
        "llm-deepseek-account",
        "session-telemetry-otel",
        "session-title-llm",
        "dsh-rsi-harness-injector",
    )
)


class DshRsiHarnessOptions(DeepSeekHarnessOptions):
    """Extended options for DSH Agent RSI experiments inside Harbor."""

    system_prompt_file: str | None = Field(
        default=None,
        description="Host file path containing the candidate system prompt to inject via Cordis systemPrompt.",
    )
    candidate_patch_file: str | None = Field(
        default=None,
        description="Host YAML file path containing an L3 candidate Cordis patch list to merge safely.",
    )
    candidate_files_dir: str | None = Field(
        default=None,
        description="Optional host directory containing frozen candidate plugin/helper files to upload.",
    )
    max_steps: int | None = Field(
        default=None,
        ge=1,
        description="Optional hard root-agent step cap enforced via Cordis agent/pre-step.",
    )
    max_tree_steps: int | None = Field(
        default=None,
        ge=1,
        description="Optional combined root + local subagent step cap enforced via Cordis agent/pre-step.",
    )
    extra_ca_certs_file: str | None = Field(
        default=None,
        description="Optional host CA certificate bundle path to upload into the container for proxy/enterprise TLS.",
    )
    runtime_cache_dir: str | None = Field(
        default=None,
        description="Optional host directory to cache packed Node + @deepseek-ai/dsh tarballs across fresh containers.",
    )


_SAFE_CACHE_SEGMENT_RE = re.compile(r"[^A-Za-z0-9._-]+")
_REMOTE_CACHE_TARBALL = "/tmp/dsh-runtime-cache.tar.gz"
_REMOTE_PACK_TARBALL = "/tmp/dsh-runtime-pack.tar.gz"
_CACHE_RECOVERABLE_ERRORS: tuple[type[Exception], ...] = (
    OSError,
    RuntimeError,
    subprocess.SubprocessError,
)


def build_runtime_cache_filename(version: str | None, arch: str, libc: str) -> str | None:
    """Build a deterministic cache tarball name for a pinned DSH version + platform."""
    if version is None or not version.strip():
        return None
    safe_ver = _SAFE_CACHE_SEGMENT_RE.sub("_", version.strip())
    safe_arch = _SAFE_CACHE_SEGMENT_RE.sub("_", arch.strip() or "unknown")
    safe_libc = _SAFE_CACHE_SEGMENT_RE.sub("_", libc.strip() or "unknown")
    if safe_ver.lower() == "latest":
        return None
    return f"dsh-{safe_ver}-{safe_arch}-{safe_libc}.tar.gz"


def resolve_host_ca_bundle(
    explicit_path: str | None = None,
    env: Mapping[str, str] | None = None,
) -> Path | None:
    """Resolve an optional host public CA bundle path for container TLS passthrough."""
    if explicit_path is not None and explicit_path.strip():
        candidate = Path(explicit_path.strip())
        if not candidate.is_file():
            raise ValueError(f"extra_ca_certs_file not found: {explicit_path}")
        return candidate
    source_env = env if env is not None else os.environ
    raw = source_env.get("NODE_EXTRA_CA_CERTS", "").strip()
    if raw:
        candidate = Path(raw)
        if candidate.is_file():
            return candidate
    return None


def build_ca_env(remote_ca_path: str | None) -> dict[str, str]:
    """Build TLS CA environment defaults pointing at an uploaded container CA bundle."""
    if remote_ca_path is None:
        return {}
    return {
        "NODE_EXTRA_CA_CERTS": remote_ca_path,
        "SSL_CERT_FILE": remote_ca_path,
        "CURL_CA_BUNDLE": remote_ca_path,
        "NPM_CONFIG_CAFILE": remote_ca_path,
    }


def _rewrite_plugin_module_ref(raw_name: str, remote_files_dir: PurePosixPath | None) -> str:
    """Rewrite relative local module paths into remote_files_dir, rejecting traversal and host URIs."""
    normalized = raw_name.replace("\\", "/")
    if normalized.lower().startswith("file:") or _WIN_ABS_RE.match(normalized) or normalized.startswith("/"):
        raise ValueError(f"Candidate patch must not use absolute or URI host module path: '{raw_name}'")
    rel = PurePosixPath(normalized)
    if ".." in rel.parts:
        raise ValueError(f"Candidate patch module path escapes candidate_files_dir: '{raw_name}'")
    if normalized.startswith(("./", "../")) or normalized in (".", ".."):
        if remote_files_dir is None:
            raise ValueError(
                f"Candidate patch references local module '{raw_name}', but candidate_files_dir was not provided."
            )
        return (remote_files_dir / rel).as_posix()
    return raw_name


def validate_and_merge_candidate_patch(
    base_patches: list[PatchEntry],
    candidate_entries: object,
    remote_files_dir: PurePosixPath | None = None,
) -> list[PatchEntry]:
    """Validate candidate Cordis patch entries and append them after Harbor's base patch."""
    if candidate_entries is None:
        return list(base_patches)
    if not isinstance(candidate_entries, list):
        raise TypeError("Candidate Cordis patch YAML must be a top-level list of patch operations.")

    merged: list[PatchEntry] = list(base_patches)
    for idx, entry in enumerate(candidate_entries):
        if not isinstance(entry, dict):
            raise TypeError(f"Candidate patch entry[{idx}] must be a mapping.")

        entry_id = entry.get("id")
        if isinstance(entry_id, str) and entry_id in PROTECTED_PATCH_IDS:
            raise ValueError(
                f"Candidate patch entry[{idx}] cannot modify protected Harbor/RSI plugin id '{entry_id}'."
            )

        if "insert" in entry:
            insert_list = entry["insert"]
            if not isinstance(insert_list, list):
                raise TypeError(f"Candidate patch entry[{idx}].insert must be a list.")
            rewritten_inserts: list[PatchEntry] = []
            for sub_idx, item in enumerate(insert_list):
                if not isinstance(item, dict):
                    raise TypeError(f"Candidate patch entry[{idx}].insert[{sub_idx}] must be a mapping.")
                item_id = item.get("id")
                if isinstance(item_id, str) and item_id in PROTECTED_PATCH_IDS:
                    raise ValueError(
                        f"Candidate patch entry[{idx}].insert[{sub_idx}] cannot use protected id '{item_id}'."
                    )
                item_copy: PatchEntry = dict(item)
                if isinstance(item_copy.get("name"), str):
                    item_copy["name"] = _rewrite_plugin_module_ref(item_copy["name"], remote_files_dir)
                rewritten_inserts.append(item_copy)
            entry_copy: PatchEntry = dict(entry)
            entry_copy["insert"] = rewritten_inserts
            merged.append(entry_copy)
        else:
            merged.append(dict(entry))

    return merged


def load_candidate_patch_yaml(patch_file: Path) -> list[PatchEntry]:
    """Load and parse a candidate Cordis patch YAML file safely."""
    raw = patch_file.read_text(encoding="utf-8")
    parsed: object = yaml.safe_load(raw)
    if parsed is None:
        return []
    if not isinstance(parsed, list):
        raise TypeError(f"Candidate patch file '{patch_file}' must contain a YAML list.")
    entries: list[PatchEntry] = []
    for idx, item in enumerate(parsed):
        if not isinstance(item, dict):
            raise TypeError(f"Candidate patch file '{patch_file}' entry[{idx}] must be a mapping.")
        entries.append(dict(item))
    return entries


class DshRsiHarborAgent(DeepSeekHarness):
    """Harbor agent extending DeepSeekHarness with DSH Agent RSI harness injection."""

    options_model: ClassVar[type[DeepSeekHarnessOptions] | None] = DshRsiHarnessOptions
    options: DshRsiHarnessOptions
    _remote_ca_bundle_path: str | None = None

    async def _ensure_host_ca_uploaded(self, environment: BaseEnvironment) -> str | None:
        if self._remote_ca_bundle_path is not None:
            return self._remote_ca_bundle_path
        ca_path = resolve_host_ca_bundle(self.options.extra_ca_certs_file)
        if ca_path is None:
            return None
        mkdir_res = await environment.exec(
            command="[ -d /installed-agent ] || mkdir -p /installed-agent",
            user="root",
        )
        if mkdir_res.return_code != 0:
            raise RuntimeError(f"Failed to create /installed-agent for host CA bundle (rc={mkdir_res.return_code}).")
        await environment.upload_file(ca_path, _REMOTE_CA_BUNDLE_PATH)
        chmod_res = await environment.exec(
            command=f"chmod 644 {shlex.quote(_REMOTE_CA_BUNDLE_PATH)}",
            user="root",
        )
        if chmod_res.return_code != 0:
            raise RuntimeError(f"Failed to chmod host CA bundle at {_REMOTE_CA_BUNDLE_PATH} (rc={chmod_res.return_code}).")
        self._remote_ca_bundle_path = _REMOTE_CA_BUNDLE_PATH
        return self._remote_ca_bundle_path

    @override
    async def setup(self, environment: BaseEnvironment) -> None:
        await self._ensure_host_ca_uploaded(environment)
        await super().setup(environment)

    async def _probe_container_platform(self, environment: BaseEnvironment) -> tuple[str, str] | None:
        cmd = (
            'arch=$(uname -m 2>/dev/null || echo unknown); '
            'if [ -f /etc/alpine-release ] || '
            '{ command -v ldd >/dev/null 2>&1 && { ldd --version 2>&1 || true; } | grep -qi musl; }; '
            'then libc=musl; else libc=glibc; fi; '
            'printf "%s %s\\n" "$arch" "$libc"'
        )
        res = await self.exec_as_agent(environment, command=cmd)
        parts = (res.stdout or "").strip().split()
        if len(parts) != 2:
            return None
        return parts[0], parts[1]

    async def _try_restore_runtime_cache(
        self,
        environment: BaseEnvironment,
        cache_file: Path,
    ) -> bool:
        extract_cmd = (
            'set -e; '
            'mkdir -p "$HOME/.local/node" && '
            f'tar -xzf {shlex.quote(_REMOTE_CACHE_TARBALL)} -C "$HOME/.local/node"'
        )
        attempted_upload = False
        try:
            if not cache_file.is_file():
                return False
            attempted_upload = True
            await environment.upload_file(cache_file, _REMOTE_CACHE_TARBALL)
            await self.exec_as_root(
                environment,
                command=f"chmod 644 {shlex.quote(_REMOTE_CACHE_TARBALL)}",
            )
            await self.exec_as_agent(environment, command=extract_cmd)
            if await self.is_requested_version_installed(environment):
                self.logger.info("Restored cached DSH runtime from %s", cache_file)
                return True
        except _CACHE_RECOVERABLE_ERRORS as exc:
            self.logger.warning("Cached DSH runtime restore failed (%s); falling back to clean install", exc)
        finally:
            if attempted_upload:
                try:
                    await self.exec_as_root(
                        environment,
                        command=f"rm -f {shlex.quote(_REMOTE_CACHE_TARBALL)}",
                    )
                except _CACHE_RECOVERABLE_ERRORS as cleanup_exc:
                    self.logger.debug("Best-effort cleanup of %s failed: %s", _REMOTE_CACHE_TARBALL, cleanup_exc)

        if attempted_upload:
            try:
                await self.exec_as_agent(
                    environment,
                    command='rm -rf "$HOME/.local/node"',
                )
            except _CACHE_RECOVERABLE_ERRORS as cleanup_exc:
                self.logger.debug("Best-effort cleanup of $HOME/.local/node failed: %s", cleanup_exc)
        return False

    async def _save_runtime_cache(
        self,
        environment: BaseEnvironment,
        cache_file: Path,
    ) -> None:
        tmp_host_file = cache_file.with_name(f".{cache_file.name}.{uuid.uuid4().hex}.tmp")
        try:
            pack_cmd = (
                f"{_NODE_PATH_PREFIX}; "
                'set -e; '
                'dsh_bin=$(command -v dsh); '
                'prefix_dir=$(cd "$(dirname "$dsh_bin")/.." && pwd); '
                f'tar -czf {shlex.quote(_REMOTE_PACK_TARBALL)} -C "$prefix_dir" bin lib'
            )
            await self.exec_as_agent(environment, command=pack_cmd)
            cache_file.parent.mkdir(parents=True, exist_ok=True)
            await environment.download_file(_REMOTE_PACK_TARBALL, tmp_host_file)
            os.replace(tmp_host_file, cache_file)
            self.logger.info("Saved DSH runtime cache to %s", cache_file)
        except _CACHE_RECOVERABLE_ERRORS as exc:
            self.logger.warning("Failed to save DSH runtime cache to %s: %s", cache_file, exc)
            with contextlib.suppress(OSError):
                tmp_host_file.unlink(missing_ok=True)
        finally:
            try:
                await self.exec_as_agent(
                    environment,
                    command=f"rm -f {shlex.quote(_REMOTE_PACK_TARBALL)}",
                )
            except _CACHE_RECOVERABLE_ERRORS as cleanup_exc:
                self.logger.debug("Best-effort cleanup of %s failed: %s", _REMOTE_PACK_TARBALL, cleanup_exc)

    @override
    async def install(self, environment: BaseEnvironment) -> None:
        if await self.is_requested_version_installed(environment):
            return
        cache_dir_raw = (self.options.runtime_cache_dir or "").strip()
        if not cache_dir_raw or not self._version:
            await super().install(environment)
            return

        try:
            platform = await self._probe_container_platform(environment)
        except _CACHE_RECOVERABLE_ERRORS as exc:
            self.logger.warning("Container platform probe failed (%s); skipping DSH runtime cache", exc)
            platform = None
        cache_filename = build_runtime_cache_filename(self._version, platform[0], platform[1]) if platform else None
        if cache_filename is None:
            await super().install(environment)
            return

        cache_file = Path(cache_dir_raw) / cache_filename
        if await self._try_restore_runtime_cache(environment, cache_file):
            return

        await super().install(environment)
        await self._save_runtime_cache(environment, cache_file)

    @override
    async def _exec(
        self,
        environment: BaseEnvironment,
        command: str,
        user: str | int | None = None,
        env: dict[str, str] | None = None,
        cwd: str | None = None,
        timeout_sec: int | None = None,
    ) -> ExecResult:
        ca_env = build_ca_env(self._remote_ca_bundle_path)
        merged_env = {**ca_env, **(env or {})} if ca_env else env
        return await super()._exec(
            environment,
            command,
            user=user,
            env=merged_env,
            cwd=cwd,
            timeout_sec=timeout_sec,
        )

    async def _upload_candidate_files(
        self,
        environment: BaseEnvironment,
        host_dir: Path,
        remote_dir: PurePosixPath,
    ) -> None:
        resolved_root = host_dir.resolve()
        if not resolved_root.is_dir():
            raise ValueError(f"candidate_files_dir does not exist or is not a directory: {host_dir}")

        for dirpath, dirnames, filenames in os.walk(resolved_root, followlinks=False):
            cur = Path(dirpath)
            for dname in dirnames:
                if (cur / dname).is_symlink():
                    raise ValueError(f"Refusing symlink directory inside candidate_files_dir: {cur / dname}")
            dirnames[:] = sorted(d for d in dirnames if d not in (".git", "node_modules"))
            rel_dir = cur.relative_to(resolved_root)
            remote_cur = remote_dir / rel_dir.as_posix() if rel_dir != Path(".") else remote_dir
            await self.exec_as_agent(
                environment,
                command=f"mkdir -p -m 700 {shlex.quote(remote_cur.as_posix())}",
            )
            for fname in sorted(filenames):
                src = cur / fname
                if src.is_symlink():
                    raise ValueError(f"Refusing symlink inside candidate_files_dir: {src}")
                content = src.read_text(encoding="utf-8")
                await self._upload_config_text(
                    environment,
                    content=content,
                    remote_path=(remote_cur / fname).as_posix(),
                    filename=fname,
                )

    @override
    @with_prompt_template
    async def run(
        self,
        instruction: str,
        environment: BaseEnvironment,
        context: AgentContext,
    ) -> None:
        del context
        if self.model_name is None or not self.model_name.strip():
            raise ValueError("Model name is required for DshRsiHarborAgent.")

        connection = self.model_connection
        api_key = connection.api_key
        if api_key is None or not api_key.strip():
            raise AgentAuthenticationError(
                f"No API key found for deepseek-harness (provider={connection.provider!r}). "
                "Set the provider API key environment variable or pass --api-key-name."
            )
        await self._ensure_host_ca_uploaded(environment)

        model_id = (
            connection.model_id
            if connection.model_id is not None and connection.model_id.strip()
            else self.model_name
        )
        base_url = self._resolve_base_url(connection)
        wire_protocol = self._resolve_wire_protocol(connection)

        run_dir = PurePosixPath(f"{self._REMOTE_RUNTIME_PREFIX}-{uuid.uuid4().hex}")
        dsh_home = run_dir / "home"
        patch_path = run_dir / "dsh-harbor-patch.yml"
        instruction_path = run_dir / "dsh-instruction.txt"
        plugin_remote_path = run_dir / "dsh_rsi_cordis_plugin.mjs"
        system_remote_path = run_dir / "variant-system.md"
        remote_files_dir = run_dir / "harness-files"
        runtime_summary_path = self.environment_logs_dir / _RUNTIME_SUMMARY_FILENAME

        await self.exec_as_agent(
            environment,
            command=(
                f"mkdir -p -m 700 {shlex.quote(run_dir.as_posix())} "
                f"{shlex.quote(dsh_home.as_posix())} && "
                f"mkdir -p {shlex.quote(self.environment_logs_dir.as_posix())}"
            ),
        )

        patch_doc = self._build_patch_document(
            model_id=model_id,
            base_url=base_url,
            wire_protocol=wire_protocol,
            provider=connection.provider,
        )

        system_text = ""
        if self.options.system_prompt_file:
            sys_file = Path(self.options.system_prompt_file)
            if not sys_file.is_file():
                raise ValueError(f"system_prompt_file not found: {sys_file}")
            system_text = sys_file.read_text(encoding="utf-8")

        need_rsi_plugin = bool(
            system_text.strip()
            or self.options.max_steps is not None
            or self.options.max_tree_steps is not None
        )
        if need_rsi_plugin:
            await self._upload_config_text(
                environment,
                content=_PLUGIN_SOURCE_PATH.read_text(encoding="utf-8"),
                remote_path=plugin_remote_path.as_posix(),
                filename="dsh_rsi_cordis_plugin.mjs",
            )
            plugin_cfg: dict[str, object] = {
                "runtimeSummaryPath": runtime_summary_path.as_posix(),
            }
            if system_text.strip():
                await self._upload_config_text(
                    environment,
                    content=system_text,
                    remote_path=system_remote_path.as_posix(),
                    filename="variant-system.md",
                )
                plugin_cfg["systemPromptFile"] = system_remote_path.as_posix()
            if self.options.max_steps is not None:
                plugin_cfg["maxSteps"] = self.options.max_steps
            if self.options.max_tree_steps is not None:
                plugin_cfg["maxTreeSteps"] = self.options.max_tree_steps

            patch_doc.append(
                {
                    "insert": [
                        {
                            "id": "dsh-rsi-harness-injector",
                            "name": plugin_remote_path.as_posix(),
                            "config": plugin_cfg,
                        }
                    ]
                }
            )

        uploaded_files_dir: PurePosixPath | None = None
        if self.options.candidate_files_dir:
            await self._upload_candidate_files(
                environment,
                Path(self.options.candidate_files_dir),
                remote_files_dir,
            )
            uploaded_files_dir = remote_files_dir

        if self.options.candidate_patch_file:
            cand_entries = load_candidate_patch_yaml(Path(self.options.candidate_patch_file))
            patch_doc = validate_and_merge_candidate_patch(
                patch_doc,
                cand_entries,
                remote_files_dir=uploaded_files_dir,
            )

        patch_yaml = self._dump_patch_yaml(patch_doc)
        self._last_instruction = instruction
        await self._upload_config_text(
            environment,
            content=patch_yaml,
            remote_path=patch_path.as_posix(),
            filename="dsh-harbor-patch.yml",
        )
        await self._upload_config_text(
            environment,
            content=instruction,
            remote_path=instruction_path.as_posix(),
            filename="dsh-instruction.txt",
        )

        permission_mode = self.options.permission_mode
        approval_policy = self.options.approval_policy
        events_path = (self.environment_logs_dir / self._EVENTS_FILENAME).as_posix()

        run_env: dict[str, str] = {
            **connection.env,
            **self.mcp_header_env.env,
            "DSH_HOME": dsh_home.as_posix(),
            "DSH_HARBOR_API_KEY": api_key,
            "DSH_PERMISSION_MODE": permission_mode,
        }
        if not self.options.disable_web_search and self._is_native_deepseek_web_route(
            connection=connection,
            base_url=base_url,
        ):
            run_env["DEEPSEEK_API_KEY"] = api_key

        cmd = (
            f"{_NODE_PATH_PREFIX}; "
            "{ exec 4>&1; status=$(exec 3>&1; { "
            "dsh --profile headless "
            f"--patch {shlex.quote(patch_path.as_posix())} "
            "--json "
            f"--permission-mode {shlex.quote(permission_mode)} "
            f"--approval-policy {shlex.quote(approval_policy)} "
            f"- < {shlex.quote(instruction_path.as_posix())} "
            '3>&- 4>&- 2>&1; echo "$?" >&3; } | '
            f"tee {shlex.quote(events_path)} 3>&- >&4"
            ") || status=$?; exec 4>&-; "
            'if [ "${status:-1}" != 0 ]; then exit "${status:-1}"; fi; }'
        )

        await self.exec_as_agent(environment, command=cmd, env=run_env)
