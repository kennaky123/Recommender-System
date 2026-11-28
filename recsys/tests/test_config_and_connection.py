# recsys/tests/test_config_and_connection.py
import importlib


def test_recsys_package_and_core_dependencies_are_importable():
    import recsys

    assert recsys.__version__ == "0.1.0"
    for module_name in (
        "numpy",
        "scipy",
        "pandas",
        "psycopg",
        "pydantic",
        "dotenv",
        "matplotlib",
        "tabulate",
    ):
        assert importlib.import_module(module_name) is not None
