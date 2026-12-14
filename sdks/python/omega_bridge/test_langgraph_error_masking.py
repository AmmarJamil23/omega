import os
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from omega_bridge.adapters.langgraph import _caller_strings, _format_langgraph_error, _is_model_call_exception


class LangGraphErrorMaskingTest(unittest.TestCase):
    def test_includes_class_and_masks_secret_values(self):
        secret = "tok-" + "998877665544332211"
        os.environ["OPENROUTER_API_KEY"] = secret
        try:
            err = ValueError(f"custom boom with {secret} inside")
            detail = _format_langgraph_error(err)
            self.assertIn("ValueError", detail)
            self.assertIn("custom boom", detail)
            self.assertIn("[REDACTED]", detail)
            self.assertNotIn(secret, detail)
        finally:
            os.environ.pop("OPENROUTER_API_KEY", None)

    def test_non_model_runtime_error_surfaces_in_frame(self):
        err = RuntimeError("starter boom")
        self.assertFalse(_is_model_call_exception(err))
        detail = _format_langgraph_error(err)
        self.assertEqual(detail, "RuntimeError: starter boom")

    def test_caller_values_are_redacted_from_the_detail(self):
        planted = "typed-planted-" + "0123456789abcdef"
        caller = _caller_strings({"changeme": "hi"}, None, {"token": planted, "limit": planted}, {"nested": [planted]})
        self.assertEqual(caller, [planted])  # strings under 4 characters are kept as they are
        err = ValueError(f"limit: input should be a valid integer, got {planted!r}")
        detail = _format_langgraph_error(err, caller)
        self.assertNotIn(planted, detail)
        self.assertEqual(detail, "ValueError: limit: input should be a valid integer, got '[REDACTED]'")


if __name__ == "__main__":
    unittest.main()
