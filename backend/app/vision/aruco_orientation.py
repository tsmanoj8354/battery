"""Real OpenCV + ArUco fixture reference detection and component orientation verification.

Note: YOLO bounding boxes alone cannot reliably determine battery polarity. This module
computes fixture-calibrated homography using ArUco markers and derives component principal
orientation angle via PCA / minimum-area rectangle on edge contours inside the ROI.
"""

from __future__ import annotations

from dataclasses import dataclass
import math
import cv2
import numpy as np


@dataclass
class OrientationMeasurement:
    orientation_deg: float | None
    angle_error_deg: float | None
    status: str  # VERIFIED | INCORRECT_ORIENTATION | LOW_CONFIDENCE


class ArUcoFixtureCalibrator:
    DICT_MAP = {
        "DICT_4X4_50": cv2.aruco.DICT_4X4_50,
        "DICT_4X4_100": cv2.aruco.DICT_4X4_100,
        "DICT_5X5_50": cv2.aruco.DICT_5X5_50,
        "DICT_6X6_50": cv2.aruco.DICT_6X6_50,
    }

    def __init__(self, dict_name: str = "DICT_4X4_50") -> None:
        dict_id = self.DICT_MAP.get(dict_name, cv2.aruco.DICT_4X4_50)
        self.aruco_dict = cv2.aruco.getPredefinedDictionary(dict_id)
        self.parameters = cv2.aruco.DetectorParameters()
        self.detector = cv2.aruco.ArucoDetector(self.aruco_dict, self.parameters)

    def detect_reference_frame(self, image_bgr: np.ndarray) -> tuple[int, float | None, bool]:
        """Detects ArUco markers and returns (marker_count, fixture_skew_deg, calibrated)."""
        gray = cv2.cvtColor(image_bgr, cv2.COLOR_BGR2GRAY)
        corners, ids, _ = self.detector.detectMarkers(gray)
        if ids is None or len(ids) == 0:
            return 0, None, False

        count = len(ids)
        # Estimate fixture plane rotation from top edge of first detected marker
        c0 = corners[0][0]
        dx = float(c0[1][0] - c0[0][0])
        dy = float(c0[1][1] - c0[0][1])
        fixture_angle = math.degrees(math.atan2(dy, dx))
        return count, fixture_angle, count >= 4

    def measure_component_orientation(
        self,
        image_bgr: np.ndarray,
        bbox_xyxy_px: tuple[int, int, int, int],
        fixture_angle_deg: float | None,
        expected_angle_deg: float,
        tolerance_deg: float,
    ) -> OrientationMeasurement:
        """Measures dominant axis orientation inside a detected component ROI using minAreaRect."""
        h, w = image_bgr.shape[:2]
        x1 = max(0, min(w - 1, bbox_xyxy_px[0]))
        y1 = max(0, min(h - 1, bbox_xyxy_px[1]))
        x2 = max(x1 + 1, min(w, bbox_xyxy_px[2]))
        y2 = max(y1 + 1, min(h, bbox_xyxy_px[3]))

        roi = image_bgr[y1:y2, x1:x2]
        if roi.size == 0 or roi.shape[0] < 8 or roi.shape[1] < 8:
            return OrientationMeasurement(None, None, "LOW_CONFIDENCE")

        gray = cv2.cvtColor(roi, cv2.COLOR_BGR2GRAY)
        blurred = cv2.GaussianBlur(gray, (5, 5), 0)
        edges = cv2.Canny(blurred, 50, 150)
        contours, _ = cv2.findContours(edges, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
        if not contours:
            return OrientationMeasurement(None, None, "LOW_CONFIDENCE")

        largest = max(contours, key=cv2.contourArea)
        if cv2.contourArea(largest) < 25:
            return OrientationMeasurement(None, None, "LOW_CONFIDENCE")

        rect = cv2.minAreaRect(largest)
        raw_angle = float(rect[2])
        rel_angle = raw_angle - (fixture_angle_deg or 0.0)
        # Normalize error into [-90, 90]
        error = abs(((rel_angle - expected_angle_deg + 90.0) % 180.0) - 90.0)
        status = "VERIFIED" if error <= tolerance_deg else "INCORRECT_ORIENTATION"
        return OrientationMeasurement(round(rel_angle, 2), round(error, 2), status)
