"""Standalone CLI script to export YOLO weights to ONNX and verify execution in ONNX Runtime."""

import argparse
from pathlib import Path
import numpy as np
import onnxruntime as ort
from ultralytics import YOLO


def main() -> None:
    parser = argparse.ArgumentParser(description="Export and validate ONNX model")
    parser.add_argument("--weights", required=True, help="Path to best.pt")
    parser.add_argument("--imgsz", type=int, default=640)
    parser.add_argument("--opset", type=int, default=17)
    args = parser.parse_args()

    model = YOLO(args.weights)
    onnx_path = Path(str(model.export(format="onnx", imgsz=args.imgsz, opset=args.opset, simplify=True)))
    sess = ort.InferenceSession(str(onnx_path), providers=["CPUExecutionProvider"])
    inp = sess.get_inputs()[0]
    dummy = np.zeros((1, 3, args.imgsz, args.imgsz), dtype=np.float32)
    outputs = sess.run(None, {inp.name: dummy})
    if not outputs or outputs[0] is None:
        raise RuntimeError("ONNX verification failed: empty output tensor.")
    print(f"Verified ONNX artifact: {onnx_path} | output shape={outputs[0].shape}")


if __name__ == "__main__":
    main()
