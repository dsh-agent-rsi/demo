"""Unit tests for DshRsiHarborAgent Cordis patch validation and merging."""

from __future__ import annotations

import sys
import tempfile
import unittest
from pathlib import Path, PurePosixPath

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "integrations" / "harbor"))

from dsh_rsi_agent import (
    PROTECTED_PATCH_IDS,
    DshRsiHarnessOptions,
    load_candidate_patch_yaml,
    validate_and_merge_candidate_patch,
)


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


if __name__ == "__main__":
    unittest.main()
