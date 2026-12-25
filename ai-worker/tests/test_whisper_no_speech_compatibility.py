import unittest

from transformers.generation.logits_process import WhisperNoSpeechDetection

from app.main import patch_whisper_no_speech_detection_inputs


class WhisperNoSpeechCompatibilityTests(unittest.TestCase):
    def test_removes_duplicate_decoder_input_ids_from_forward_inputs(self) -> None:
        class FakeWhisperModel:
            def prepare_inputs_for_generation(self, **inputs):
                return {
                    "decoder_input_ids": inputs["input_ids"],
                    "inputs": inputs["inputs"],
                }

        patch_whisper_no_speech_detection_inputs()
        processor = WhisperNoSpeechDetection(no_speech_token=1, begin_index=2)
        processor.set_model(FakeWhisperModel())
        processor.set_inputs({"inputs": "audio-features", "input_ids": "decoder-tokens"})

        self.assertEqual("audio-features", processor.inputs["input_features"])
        self.assertEqual("decoder-tokens", processor.inputs["decoder_input_ids"])
        self.assertNotIn("input_ids", processor.inputs)


if __name__ == "__main__":
    unittest.main()
