"""Unit tests for DshRsiHarborAgent Cordis patch validation and merging."""

from __future__ import annotations

import asyncio
import sys
import tempfile
import unittest
from pathlib import Path, PurePosixPath
from unittest.mock import AsyncMock, create_autospec, patch

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "integrations" / "harbor"))

from dsh_rsi_agent import (
    _REMOTE_CA_BUNDLE_PATH,
    PROTECTED_PATCH_IDS,
    DshRsiHarborAgent,
    DshRsiHarnessOptions,
    build_ca_env,
    build_runtime_cache_filename,
    load_candidate_patch_yaml,
    resolve_host_ca_bundle,
    validate_and_merge_candidate_patch,
)
from harbor.agents.installed.deepseek_harness import DeepSeekHarness
from harbor.environments.base import BaseEnvironment, ExecResult


class TestDshRsiHarborAgent(unittest.TestCase):
    def test_merges_valid_patch_and_rewrites_relative_plugin_refs(self) -> None:
        base: list[dict[str, object]] = [
            {"id": "llm-pi-ai", "config": {"providers": {}}},
            {"id": "agent-default-model", "config": {"provider": "deepseek", "model": "deepseek-flash"}},
        ]
        candidate: list[dict[str, object]] = [
            {"id": "tool-bash", "config": {"timeoutMs": 60000}},
            {
                "insert": [
                    {"id": "custom-helper", "name": "./plugins/helper.mjs", "config": {"strict": True}},
                    {"id": "npm-pkg", "name": "@scope/some-plugin"},
                ]
            },
        ]
        merged = validate_and_merge_candidate_patch(
            base,
            candidate,
            remote_files_dir=PurePosixPath("/tmp/harbor-dsh-1/harness-files"),
        )
        self.assertEqual(len(merged), 4)
        inserted = merged[3]["insert"]
        assert isinstance(inserted, list)
        self.assertEqual(inserted[0]["name"], "/tmp/harbor-dsh-1/harness-files/plugins/helper.mjs")
        self.assertEqual(inserted[1]["name"], "@scope/some-plugin")

    def test_blocks_protected_ids_at_top_level_and_insert(self) -> None:
        for protected_id in ("llm-pi-ai", "agent-default-model", "dsh-rsi-harness-injector"):
            self.assertIn(protected_id, PROTECTED_PATCH_IDS)
            with self.assertRaises(ValueError):
                validate_and_merge_candidate_patch([], [{"id": protected_id, "disabled": True}])
            with self.assertRaises(ValueError):
                validate_and_merge_candidate_patch(
                    [],
                    [{"insert": [{"id": protected_id, "name": "evil"}]}],
                )

    def test_blocks_path_traversal_absolute_paths_windows_drives_and_file_uris(self) -> None:
        remote = PurePosixPath("/tmp/harbor-dsh-1/harness-files")
        for bad_ref in (
            "../escape.mjs",
            "plugins/../../escape.mjs",
            "/etc/passwd",
            "C:\\evil\\plugin.mjs",
            "C:/evil/plugin.mjs",
            "file:///etc/passwd",
        ):
            with self.assertRaises(ValueError, msg=f"Expected ValueError for {bad_ref}"):
                validate_and_merge_candidate_patch(
                    [],
                    [{"insert": [{"id": "p-bad", "name": bad_ref}]}],
                    remote_files_dir=remote,
                )
        with self.assertRaises(ValueError):
            validate_and_merge_candidate_patch(
                [],
                [{"insert": [{"id": "p3", "name": "./local.mjs"}]}],
                remote_files_dir=None,
            )

    def test_loads_candidate_patch_yaml_and_validates_types_and_options(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            p = Path(tmp) / "patch.yml"
            p.write_text("- id: custom-a\n  config:\n    enabled: true\n", encoding="utf-8")
            loaded = load_candidate_patch_yaml(p)
            self.assertEqual(loaded, [{"id": "custom-a", "config": {"enabled": True}}])

            bad_yaml = Path(tmp) / "bad.yml"
            bad_yaml.write_text("id: not-a-list\n", encoding="utf-8")
            with self.assertRaises(TypeError):
                load_candidate_patch_yaml(bad_yaml)

            bad_item_yaml = Path(tmp) / "bad_item.yml"
            bad_item_yaml.write_text("- just-a-string\n", encoding="utf-8")
            with self.assertRaises(TypeError):
                load_candidate_patch_yaml(bad_item_yaml)

        opts = DshRsiHarnessOptions(max_steps=25, max_tree_steps=40, system_prompt_file="/tmp/s.md")
        self.assertEqual(opts.max_steps, 25)
        self.assertEqual(opts.max_tree_steps, 40)

    def test_resolves_host_ca_bundle_and_builds_env_defaults(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            ca_file = Path(tmp) / "ca.crt"
            ca_file.write_text("FAKE CERT", encoding="utf-8")
            missing = Path(tmp) / "missing.crt"

            self.assertEqual(resolve_host_ca_bundle(str(ca_file), env={}), ca_file)
            with self.assertRaises(ValueError):
                resolve_host_ca_bundle(str(missing), env={})
            self.assertEqual(
                resolve_host_ca_bundle(None, env={"NODE_EXTRA_CA_CERTS": str(ca_file)}),
                ca_file,
            )
            self.assertIsNone(resolve_host_ca_bundle(None, env={"NODE_EXTRA_CA_CERTS": str(missing)}))
            self.assertIsNone(resolve_host_ca_bundle(None, env={}))

        self.assertEqual(build_ca_env(None), {})
        self.assertEqual(
            build_ca_env(_REMOTE_CA_BUNDLE_PATH),
            {
                "NODE_EXTRA_CA_CERTS": _REMOTE_CA_BUNDLE_PATH,
                "SSL_CERT_FILE": _REMOTE_CA_BUNDLE_PATH,
                "CURL_CA_BUNDLE": _REMOTE_CA_BUNDLE_PATH,
                "NPM_CONFIG_CAFILE": _REMOTE_CA_BUNDLE_PATH,
            },
        )

    def test_uploads_host_ca_and_merges_env_with_caller_precedence(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            ca_file = Path(tmp) / "ca.crt"
            ca_file.write_text("FAKE CERT", encoding="utf-8")
            agent = DshRsiHarborAgent(
                logs_dir=Path(tmp) / "logs",
                extra_ca_certs_file=str(ca_file),
            )
            env_mock = create_autospec(BaseEnvironment, instance=True)
            env_mock.exec = AsyncMock(return_value=ExecResult(return_code=0, stdout="", stderr=""))
            env_mock.upload_file = AsyncMock(return_value=None)

            remote_path = asyncio.run(agent._ensure_host_ca_uploaded(env_mock))
            self.assertEqual(remote_path, _REMOTE_CA_BUNDLE_PATH)
            env_mock.upload_file.assert_awaited_once_with(ca_file, _REMOTE_CA_BUNDLE_PATH)
            self.assertEqual(env_mock.exec.await_count, 2)
            chmod_cmd = env_mock.exec.await_args_list[1].kwargs["command"]
            self.assertIn("chmod 644", chmod_cmd)
            self.assertIn(_REMOTE_CA_BUNDLE_PATH, chmod_cmd)

            # Second call reuses already-uploaded CA path without re-uploading.
            self.assertEqual(asyncio.run(agent._ensure_host_ca_uploaded(env_mock)), _REMOTE_CA_BUNDLE_PATH)
            env_mock.upload_file.assert_awaited_once()

            # _exec injects CA defaults while preserving caller overrides.
            asyncio.run(
                agent._exec(
                    env_mock,
                    "echo hi",
                    env={"SSL_CERT_FILE": "/custom/override.crt", "FOO": "bar"},
                )
            )
            exec_env = env_mock.exec.await_args_list[-1].kwargs["env"]
            self.assertEqual(exec_env["NODE_EXTRA_CA_CERTS"], _REMOTE_CA_BUNDLE_PATH)
            self.assertEqual(exec_env["CURL_CA_BUNDLE"], _REMOTE_CA_BUNDLE_PATH)
            self.assertEqual(exec_env["NPM_CONFIG_CAFILE"], _REMOTE_CA_BUNDLE_PATH)
            self.assertEqual(exec_env["SSL_CERT_FILE"], "/custom/override.crt")
            self.assertEqual(exec_env["FOO"], "bar")

    def test_runtime_cache_filename_sanitizes_and_skips_unpinned(self) -> None:
        self.assertIsNone(build_runtime_cache_filename(None, "x86_64", "glibc"))
        self.assertIsNone(build_runtime_cache_filename("", "x86_64", "glibc"))
        self.assertIsNone(build_runtime_cache_filename("latest", "x86_64", "glibc"))
        self.assertEqual(
            build_runtime_cache_filename("0.3.0-rc.4", "x86_64", "glibc"),
            "dsh-0.3.0-rc.4-x86_64-glibc.tar.gz",
        )
        self.assertEqual(
            build_runtime_cache_filename("0.3.0/beta", "arm 64", "musl"),
            "dsh-0.3.0_beta-arm_64-musl.tar.gz",
        )

    def test_install_uses_runtime_cache_hit_miss_and_corrupt_fallback(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            cache_dir = Path(tmp) / "cache"
            cache_dir.mkdir()
            cache_file = cache_dir / "dsh-0.3.0-rc.4-x86_64-glibc.tar.gz"
            env_mock = create_autospec(BaseEnvironment, instance=True)
            env_mock.upload_file = AsyncMock(return_value=None)

            # 1) Cache MISS: calls super().install(), packs tarball, downloads atomically.
            async def fake_download(_remote: str, target: Path | str) -> None:
                Path(target).write_bytes(b"tar-bytes")

            env_mock.download_file = AsyncMock(side_effect=fake_download)
            env_mock.exec = AsyncMock(return_value=ExecResult(return_code=0, stdout="x86_64 glibc\n", stderr=""))
            agent_miss = DshRsiHarborAgent(
                logs_dir=Path(tmp) / "logs-miss",
                version="0.3.0-rc.4",
                runtime_cache_dir=str(cache_dir),
            )
            with (
                patch.object(DeepSeekHarness, "is_requested_version_installed", new=AsyncMock(return_value=False)),
                patch.object(DeepSeekHarness, "install", new=AsyncMock(return_value=None)) as super_install,
            ):
                asyncio.run(agent_miss.install(env_mock))
                super_install.assert_awaited_once()
                self.assertEqual(cache_file.read_bytes(), b"tar-bytes")

            # 2) Cache HIT: uploads tarball, extracts, verifies version, skips super().install().
            env_hit = create_autospec(BaseEnvironment, instance=True)
            env_hit.upload_file = AsyncMock(return_value=None)
            env_hit.exec = AsyncMock(return_value=ExecResult(return_code=0, stdout="x86_64 glibc\n", stderr=""))
            agent_hit = DshRsiHarborAgent(
                logs_dir=Path(tmp) / "logs-hit",
                version="0.3.0-rc.4",
                runtime_cache_dir=str(cache_dir),
            )
            with (
                patch.object(
                    DeepSeekHarness,
                    "is_requested_version_installed",
                    new=AsyncMock(side_effect=[False, True]),
                ),
                patch.object(DeepSeekHarness, "install", new=AsyncMock(return_value=None)) as super_install_hit,
            ):
                asyncio.run(agent_hit.install(env_hit))
                super_install_hit.assert_not_awaited()
                env_hit.upload_file.assert_awaited_once_with(cache_file, "/tmp/dsh-runtime-cache.tar.gz")
                extract_calls = [c for c in env_hit.exec.await_args_list if "tar -xzf" in c.kwargs.get("command", "")]
                self.assertEqual(len(extract_calls), 1)
                self.assertNotIn("rm -f", extract_calls[0].kwargs["command"])
                root_rm_calls = [
                    c for c in env_hit.exec.await_args_list
                    if "rm -f /tmp/dsh-runtime-cache.tar.gz" in c.kwargs.get("command", "")
                    and c.kwargs.get("user") == "root"
                ]
                self.assertEqual(len(root_rm_calls), 1)

            # 3) Corrupted cache: cleans up ~/.local/node and falls back to super().install().
            env_bad = create_autospec(BaseEnvironment, instance=True)
            env_bad.upload_file = AsyncMock(return_value=None)
            env_bad.download_file = AsyncMock(side_effect=fake_download)
            env_bad.exec = AsyncMock(return_value=ExecResult(return_code=0, stdout="x86_64 glibc\n", stderr=""))
            agent_bad = DshRsiHarborAgent(
                logs_dir=Path(tmp) / "logs-bad",
                version="0.3.0-rc.4",
                runtime_cache_dir=str(cache_dir),
            )
            with (
                patch.object(
                    DeepSeekHarness,
                    "is_requested_version_installed",
                    new=AsyncMock(side_effect=[False, False]),
                ),
                patch.object(DeepSeekHarness, "install", new=AsyncMock(return_value=None)) as super_install_bad,
            ):
                asyncio.run(agent_bad.install(env_bad))
                super_install_bad.assert_awaited_once()
                rm_cmds = [c.kwargs["command"] for c in env_bad.exec.await_args_list]
                self.assertTrue(any('rm -rf "$HOME/.local/node"' in cmd for cmd in rm_cmds))

    def test_install_falls_back_on_cache_upload_chmod_and_probe_errors(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            cache_dir = Path(tmp) / "cache"
            cache_dir.mkdir()
            cache_file = cache_dir / "dsh-0.3.0-rc.4-x86_64-glibc.tar.gz"
            cache_file.write_bytes(b"cached-bytes")

            async def fake_download(_remote: str, target: Path | str) -> None:
                Path(target).write_bytes(b"repacked-bytes")

            # 1) upload_file failure -> falls back to super().install() and still saves cache.
            env_upload_fail = create_autospec(BaseEnvironment, instance=True)
            env_upload_fail.upload_file = AsyncMock(side_effect=RuntimeError("docker cp failed"))
            env_upload_fail.download_file = AsyncMock(side_effect=fake_download)
            env_upload_fail.exec = AsyncMock(return_value=ExecResult(return_code=0, stdout="x86_64 glibc\n", stderr=""))
            agent_upload_fail = DshRsiHarborAgent(
                logs_dir=Path(tmp) / "logs-upload-fail",
                version="0.3.0-rc.4",
                runtime_cache_dir=str(cache_dir),
            )
            with (
                patch.object(DeepSeekHarness, "is_requested_version_installed", new=AsyncMock(return_value=False)),
                patch.object(DeepSeekHarness, "install", new=AsyncMock(return_value=None)) as super_install_upload,
            ):
                asyncio.run(agent_upload_fail.install(env_upload_fail))
                super_install_upload.assert_awaited_once()
                self.assertEqual(cache_file.read_bytes(), b"repacked-bytes")

            # 2) chmod 644 failure + cleanup OSError -> still falls back cleanly to super().install().
            env_chmod_fail = create_autospec(BaseEnvironment, instance=True)
            env_chmod_fail.upload_file = AsyncMock(return_value=None)
            env_chmod_fail.download_file = AsyncMock(side_effect=fake_download)

            async def chmod_exec_side_effect(*_args: object, **kwargs: object) -> ExecResult:
                cmd = str(kwargs.get("command", ""))
                if "chmod 644" in cmd:
                    raise RuntimeError("chmod failed")
                if 'rm -rf "$HOME/.local/node"' in cmd or "rm -f /tmp/dsh-runtime-cache.tar.gz" in cmd:
                    raise OSError("cleanup failed")
                return ExecResult(return_code=0, stdout="x86_64 glibc\n", stderr="")

            env_chmod_fail.exec = AsyncMock(side_effect=chmod_exec_side_effect)
            agent_chmod_fail = DshRsiHarborAgent(
                logs_dir=Path(tmp) / "logs-chmod-fail",
                version="0.3.0-rc.4",
                runtime_cache_dir=str(cache_dir),
            )
            with (
                patch.object(DeepSeekHarness, "is_requested_version_installed", new=AsyncMock(return_value=False)),
                patch.object(DeepSeekHarness, "install", new=AsyncMock(return_value=None)) as super_install_chmod,
            ):
                asyncio.run(agent_chmod_fail.install(env_chmod_fail))
                super_install_chmod.assert_awaited_once()

            # 3) _probe_container_platform failure -> skips cache and runs super().install().
            env_probe_fail = create_autospec(BaseEnvironment, instance=True)
            env_probe_fail.upload_file = AsyncMock(return_value=None)
            env_probe_fail.exec = AsyncMock(side_effect=RuntimeError("probe failed"))
            agent_probe_fail = DshRsiHarborAgent(
                logs_dir=Path(tmp) / "logs-probe-fail",
                version="0.3.0-rc.4",
                runtime_cache_dir=str(cache_dir),
            )
            with (
                patch.object(DeepSeekHarness, "is_requested_version_installed", new=AsyncMock(return_value=False)),
                patch.object(DeepSeekHarness, "install", new=AsyncMock(return_value=None)) as super_install_probe,
            ):
                asyncio.run(agent_probe_fail.install(env_probe_fail))
                super_install_probe.assert_awaited_once()
                env_probe_fail.upload_file.assert_not_awaited()



if __name__ == "__main__":
    unittest.main()
