"""Export a YOLO model for the web app.

    python export_module.py            exports yolo11n.pt
    python export_module.py best.pt    exports your own trained model

This also writes model.json, which tells the web page and the server which model
to use and what it can detect. Nothing else needs to change for a new model.
"""

import argparse
import json
import shutil
from pathlib import Path

ROOT = Path(__file__).resolve().parent


def write_model_info(file_name: str, image_size: int, class_names: list[str]) -> None:
    info = {"file": file_name, "inputSize": image_size, "classes": class_names}
    (ROOT / "model.json").write_text(
        json.dumps(info, indent=2) + "\n", encoding="utf-8", newline="\n"
    )


def main() -> None:
    parser = argparse.ArgumentParser(description="Export a YOLO model for the web app.")
    parser.add_argument("weights", nargs="?", default=str(ROOT / "yolo11n.pt"))
    parser.add_argument("--imgsz", type=int, default=320, help="must be a multiple of 32")
    args = parser.parse_args()

    from ultralytics import YOLO

    model = YOLO(args.weights)
    exported = Path(model.export(format="onnx", imgsz=args.imgsz)).resolve()

    # The web app loads the model from this folder.
    destination = ROOT / exported.name
    if exported != destination:
        shutil.copyfile(exported, destination)

    class_names = [model.names[i] for i in range(len(model.names))]
    write_model_info(destination.name, args.imgsz, class_names)
    print(f"Exported {destination.name}, which can detect {len(class_names)} classes.")


if __name__ == "__main__":
    main()
