"""Runs the Azure result tests in tests/azure_test.js (needs Node)."""
import shutil
import subprocess
from pathlib import Path

import pytest


@pytest.mark.skipif(shutil.which("node") is None, reason="node not installed")
def test_azure_analysis():
    script = Path(__file__).with_name("azure_test.js")
    run = subprocess.run(["node", str(script)], capture_output=True, text=True)
    assert run.returncode == 0, run.stdout + run.stderr
