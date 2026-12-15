import os
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from omega_bridge.adapters.langgraph import _format_langgraph_error, _is_model_call_exception


class LangGraphErrorMaskingTests(unittest.TestCase):
    def test_formats_exception_class_and_message(self):
        detail = _format_langgraph_error(RuntimeError("missing provider configuration"))
        self.assertEqual(detail, "RuntimeError: missing provider configuration")

    def test_masks_env_secrets_and_thread_state_values(self):
        env_fixture = "fixture-env-value-1122"
        ctx_fixture = "fixture-ctx-value-3344"
        declared_fixture = "declared-env-value-5566"
        old_key = os.environ.get("TEST_BRIDGE_API_KEY")
        old_declared_val = os.environ.get("CUSTOM_DEPLOY_ENDPOINT")
        old_declared_list = os.environ.get("OMEGA_BRIDGE_DEPLOY_DECLARED_ENV")
        os.environ["TEST_BRIDGE_API_KEY"] = env_fixture
        os.environ["CUSTOM_DEPLOY_ENDPOINT"] = declared_fixture
        os.environ["OMEGA_BRIDGE_DEPLOY_DECLARED_ENV"] = "CUSTOM_DEPLOY_ENDPOINT"
        try:
            detail = _format_langgraph_error(
                ValueError(f"auth failed with {env_fixture}, {declared_fixture}, and {ctx_fixture}"),
                {"context": {"token": ctx_fixture}},
            )
            self.assertIn("ValueError:", detail)
            self.assertNotIn(env_fixture, detail)
            self.assertNotIn(declared_fixture, detail)
            self.assertNotIn(ctx_fixture, detail)
            self.assertIn("[REDACTED]", detail)
        finally:
            if old_key is None:
                os.environ.pop("TEST_BRIDGE_API_KEY", None)
            else:
                os.environ["TEST_BRIDGE_API_KEY"] = old_key
            if old_declared_val is None:
                os.environ.pop("CUSTOM_DEPLOY_ENDPOINT", None)
            else:
                os.environ["CUSTOM_DEPLOY_ENDPOINT"] = old_declared_val
            if old_declared_list is None:
                os.environ.pop("OMEGA_BRIDGE_DEPLOY_DECLARED_ENV", None)
            else:
                os.environ["OMEGA_BRIDGE_DEPLOY_DECLARED_ENV"] = old_declared_list

    def test_includes_class_and_masks_secret_values(self):
        secret = "tok-" + "998877665544332211"
        old = os.environ.get("OPENROUTER_API_KEY")
        os.environ["OPENROUTER_API_KEY"] = secret
        try:
            err = ValueError(f"custom boom with {secret} inside")
            detail = _format_langgraph_error(err)
            self.assertIn("ValueError", detail)
            self.assertIn("custom boom", detail)
            self.assertIn("[REDACTED]", detail)
            self.assertNotIn(secret, detail)
        finally:
            if old is None:
                os.environ.pop("OPENROUTER_API_KEY", None)
            else:
                os.environ["OPENROUTER_API_KEY"] = old

    def test_non_model_runtime_error_surfaces_in_frame(self):
        err = RuntimeError("starter boom")
        self.assertFalse(_is_model_call_exception(err))
        detail = _format_langgraph_error(err)
        self.assertEqual(detail, "RuntimeError: starter boom")


if __name__ == "__main__":
    unittest.main()
