#!/usr/bin/env python3
"""Offline contracts against the same real gitleaks binary used by the job."""

import hashlib
import os
from pathlib import Path
import re
import shutil
import subprocess
import tempfile
import unittest


SCRIPT = Path(__file__).with_name("scan-secrets-push.sh").resolve()


class SecretScanScopeTests(unittest.TestCase):
    def setUp(self):
        self.workspace = tempfile.TemporaryDirectory(prefix="secret-scan-scope-")
        self.addCleanup(self.workspace.cleanup)
        self.root = Path(self.workspace.name)
        self.scanner = shutil.which("gitleaks")
        self.assertIsNotNone(self.scanner, "gitleaks must be installed; no skipped checks")
        self.git("init", "--initial-branch=main")
        self.git("config", "user.name", "Fixture")
        self.git("config", "user.email", "fixture@example.invalid")
        (self.root / "README.md").write_text("Bounded local fixture.\n")
        self.commit("initial clean commit")
        self.clean_sha = self.git("rev-parse", "HEAD")

    def git(self, *args):
        result = subprocess.run(
            ["git", *args], cwd=self.root, text=True, capture_output=True, check=True
        )
        return result.stdout.strip()

    def commit(self, message):
        self.git("add", "--all")
        self.git("commit", "--quiet", "-m", message)

    def add_synthetic_finding(self):
        # Derived at runtime so the committed test contains no credential-shaped value.
        value = hashlib.sha256(b"local scanner fixture only").hexdigest()
        (self.root / "finding.txt").write_text(f'api_key = "{value}"\n')
        self.commit("add synthetic scanner finding")

    def scan(self, sha):
        env = os.environ.copy()
        env.pop("GITLEAKS_CONFIG", None)
        env.pop("GITLEAKS_CONFIG_TOML", None)
        for key in list(env):
            if key.startswith("GIT_"):
                env.pop(key)
        if sha is None:
            env.pop("GITHUB_SHA", None)
        else:
            env["GITHUB_SHA"] = sha
        env["PATH"] = str(Path(self.scanner).parent) + os.pathsep + env["PATH"]
        return subprocess.run(
            ["bash", str(SCRIPT)],
            cwd=self.root,
            env=env,
            text=True,
            capture_output=True,
            timeout=20,
        )

    def assert_scan(self, sha, expected):
        result = self.scan(sha)
        # Diagnostics stay bounded and gitleaks always runs with redaction.
        self.assertEqual(result.returncode, expected, result.stderr[-1500:])
        if expected == 1:
            diagnostic = re.sub(r"\x1b\[[0-9;]*m", "", result.stderr)
            self.assertRegex(diagnostic, r"leaks found:\s*[1-9]")

    def test_unmerged_ref_is_excluded_but_merged_finding_fails(self):
        self.git("switch", "--create", "held-draft")
        self.add_synthetic_finding()
        self.assert_scan(self.git("rev-parse", "HEAD"), 1)
        self.git("switch", "main")
        self.assert_scan(self.clean_sha, 0)
        self.git("merge", "--no-ff", "held-draft", "-m", "merge fixture branch")
        self.assert_scan(self.git("rev-parse", "HEAD"), 1)

    def test_deleted_historical_finding_still_fails(self):
        self.add_synthetic_finding()
        (self.root / "finding.txt").unlink()
        self.commit("delete the finding without rewriting history")
        self.assert_scan(self.git("rev-parse", "HEAD"), 1)

    def test_later_head_does_not_replace_the_event_commit(self):
        self.add_synthetic_finding()
        self.assert_scan(self.clean_sha, 0)
        self.assert_scan(self.git("rev-parse", "HEAD"), 1)

    def test_missing_or_malformed_sha_fails_before_scanner_launch(self):
        marker = self.root / "scanner-launched"
        binary = self.root / "fake-bin" / "gitleaks"
        binary.parent.mkdir()
        binary.write_text(f'#!/bin/sh\ntouch "{marker}"\nexit 0\n')
        binary.chmod(0o755)
        self.scanner = str(binary)
        for value in (None, "", "--all", "a" * 40 + " --all", "a" * 40 + "\n"):
            with self.subTest(value=value):
                result = self.scan(value)
                self.assertEqual(result.returncode, 1)
                self.assertFalse(marker.exists())


if __name__ == "__main__":
    unittest.main(verbosity=2)
