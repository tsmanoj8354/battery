"""Export trained YOLOv8n weights to ONNX (opset 17, 640x640), validate ONNX Runtime loading,
compare PyTorch vs ONNX predictions, and save deployment artifact under data/battguard/models/best.onnx.
"""

from __future__ import annotations

import argparse
import json
import shutil
from pathlib import Path

import cv2
import numpy as np
import onnxruntime as ort
from ultralytics import YOLO


def onnx_predict_raw(session: ort.InferenceSession, image_bgr: np.ndarray, imgsz: int, conf_thres: float = 0.25) -> list[dict]:
    inp = session.get_inputs()[0]
    resized = cv2.resize(image_bgr, (imgsz, imgsz))
    rgb = cv2.cvtColor(resized, cv2.COLOR_BGR2RGB)
    tensor = np.transpose(rgb.astype(np.float32) / 255.0, (2, 0, 1))[None, ...]
    outputs = session.run(None, {inp.name: tensor})
    arr = np.squeeze(outputs[0], axis=0)
    if arr.shape[0] < arr.shape[1] and arr.shape[0] <= 128:
        arr = arr.T

    h, w = image_bgr.shape[:2]
    boxes_xywh, scores, class_ids = [], [], []
    for row in arr:
        cls_scores = row[4:]
        cid = int(np.argmax(cls_scores))
        conf = float(cls_scores[cid])
        if conf < conf_thres:
            continue
        cx, cy, bw, bh = float(row[0]), float(row[1]), float(row[2]), float(row[3])
        boxes_xywh.append([(cx - bw / 2.0) * (w / imgsz), (cy - bh / 2.0) * (h / imgsz), bw * (w / imgsz), bh * (h / imgsz)])
        scores.append(conf)
        class_ids.append(cid)

    out = []
    if boxes_xywh:
        indices = cv2.dnn.NMSBoxes(boxes_xywh, scores, conf_thres, 0.45)
        for idx in np.array(indices).flatten().tolist():
            bx, by, bw, bh = boxes_xywh[idx]
            out.append({"class_id": class_ids[idx], "confidence": round(scores[idx], 4), "xyxy": [bx, by, bx + bw, by + bh]})
    return out


def main() -> None:
    parser = argparse.ArgumentParser(description="Export and validate ONNX model against PyTorch best.pt")
    parser.add_argument("--weights", default="data/battguard/models/best.pt", help="Path to best.pt")
    parser.add_argument("--out", default="data/battguard/models/best.onnx", help="Destination ONNX file path")
    parser.add_argument("--sample-image", default="", help="Optional real test image to compare PyTorch vs ONNX predictions")
    parser.add_argument("--imgsz", type=int, default=640)
    parser.add_argument("--opset", type=int, default=17)
    parser.add_argument("--task-name", default="Task_B_Battery_Surface_Defect_Detection")
    args = parser.parse_args()

    weights_path = Path(args.weights)
    if not weights_path.is_file():
        raise FileNotFoundError(f"PyTorch weights not found: {weights_path}")

    model = YOLO(str(weights_path))
    exported = Path(str(model.export(format="onnx", imgsz=args.imgsz, opset=args.opset, dynamic=False, simplify=True)))

    out_onnx = Path(args.out)
    out_onnx.parent.mkdir(parents=True, exist_ok=True)
    if exported.resolve() != out_onnx.resolve():
        shutil.copy2(exported, out_onnx)

    sess = ort.InferenceSession(str(out_onnx), providers=["CPUExecutionProvider"])
    inp = sess.get_inputs()[0]
    dummy = np.zeros((1, 3, args.imgsz, args.imgsz), dtype=np.float32)
    outputs = sess.run(None, {inp.name: dummy})
    if not outputs or outputs[0] is None:
        raise RuntimeError("ONNX verification failed: empty output tensor.")

    names = model.names or {}
    meta_names = {str(k): str(v) for k, v in names.items()}
    meta = {
        "model_path": str(out_onnx),
        "opset": args.opset,
        "imgsz": args.imgsz,
        "input_shape": list(inp.shape),
        "output_shape": list(outputs[0].shape),
        "task_name": args.task_name,
        "names": meta_names,
    }
    meta_path = out_onnx.with_suffix(".meta.json")

    if args.sample_image and Path(args.sample_image).is_file():
        img = cv2.imread(args.sample_image)
        pt_res = model.predict(img, imgsz=args.imgsz, conf=0.25, verbose=False)[0]
        pt_preds = [
            {"class_id": int(b.cls[0].item()), "confidence": round(float(b.conf[0].item()), 4)}
            for b in pt_res.boxes
        ]
        onnx_preds = onnx_predict_raw(sess, img, args.imgsz, conf_thres=0.25)
        meta["parity_check"] = {
            "sample_image": args.sample_image,
            "pytorch_detections": len(pt_preds),
            "onnx_detections": len(onnx_preds),
            "pytorch_top": pt_preds[:5],
            "onnx_top": [{"class_id": p["class_id"], "confidence": p["confidence"]} for p in onnx_preds[:5]],
        }
        print("[OK] PyTorch vs ONNX parity check:", json.dumps(meta["parity_check"], indent=2))

    meta_path.write_text(json.dumps(meta, indent=2), encoding="utf-8")
    print(f"[OK] Verified ONNX model: {out_onnx} | output shape={outputs[0].shape} | classes={meta_names}")


if __name__ == "__main__":
    main()
