"""Read jobs, steps and release scripts of the CircleCI pipeline in tests."""

import importlib.util
import json
from pathlib import Path

import yaml


ROOT = Path(__file__).resolve().parents[2]
CI = ROOT / ".circleci"
PIPELINE = yaml.safe_load((CI / "pipeline.yml").read_text(encoding="utf-8"))
SETUP = yaml.safe_load((CI / "config.yml").read_text(encoding="utf-8"))


def load(path):
    spec = importlib.util.spec_from_file_location(path.stem.replace("-", "_"), path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def flatten(steps):
    """Steps in order, including those nested in `when`/`unless`."""
    for step in steps:
        nested = isinstance(step, dict) and (step.get("when") or step.get("unless"))
        if nested:
            yield from flatten(nested["steps"])
        else:
            yield step


def steps(job):
    return list(flatten(PIPELINE["jobs"][job]["steps"]))


def index(job, name):
    """Position of the step called `name`, or of the command or built-in step `name`."""
    for position, step in enumerate(steps(job)):
        kind, options = (step, None) if isinstance(step, str) else next(iter(step.items()))
        if name in (kind, options.get("name") if isinstance(options, dict) else None):
            return position
    raise AssertionError(f"missing step {name!r} in {job}")


def step(job, name):
    found = steps(job)[index(job, name)]
    return {} if isinstance(found, str) else next(iter(found.values()))


def command(job, name):
    return step(job, name)["command"]


def text(job):
    return json.dumps(PIPELINE["jobs"][job], ensure_ascii=False)


def catalog():
    """Workflow entries as {name: (job, options)}."""
    plan = load(CI / "scripts/plan.py")
    entries = [plan.entry(item) for item in PIPELINE["workflows"]["catalog"]["jobs"]]
    result = {name: (job, options) for name, job, options in entries}
    assert len(result) == len(entries), "workflow job names must be unique"
    return result
