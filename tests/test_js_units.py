"""Runs the smaller JS unit tests (needs Node): the Azure resampler and the
words drilled after a round."""
import shutil
import subprocess
from pathlib import Path

import pytest


@pytest.mark.skipif(shutil.which("node") is None, reason="node not installed")
@pytest.mark.parametrize("name", ["resample_test.js", "tail_test.js", "assess_test.js", "recall_test.js"])
def test_js_unit(name):
    run = subprocess.run(["node", str(Path(__file__).with_name(name))], capture_output=True, text=True)
    assert run.returncode == 0, run.stdout + run.stderr
