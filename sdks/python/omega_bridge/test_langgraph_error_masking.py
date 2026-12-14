import os
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from omega_bridge.adapters.langgraph import _format_langgraph_error


class LangGraphErrorMaskingTest(unittest.TestCase):
    def test_includes_class_and_masks_secret_values(self):
        secret = "sk-or-v1-superSecretToken987654"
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


if __name__ == "__main__":
    unittest.main()


    def test_error_frame_also_masks_secrets(self):
        from omega_bridge.adapters.langgraph import _mask_secret_tokens
        raw = "Upstream auth failed with Bearer sk-proj-SECRETTOKEN1234567890 and x-api-key=secret_val_999"
        masked = _mask_secret_tokens(raw)
        self.assertNotIn("sk-proj-SECRETTOKEN1234567890", masked)
        self.assertNotIn("secret_val_999", masked)
        self.assertIn("[REDACTED]", masked)
