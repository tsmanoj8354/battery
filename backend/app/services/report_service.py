"""Professional battery inspection PDF report generator (ReportLab with minimal PDF fallback)."""

from __future__ import annotations

import io
from typing import Any


def _escape_pdf_text(text: str) -> str:
    return text.replace("\\", "\\\\").replace("(", "\\(").replace(")", "\\)")


def _build_minimal_pdf(lines: list[str]) -> bytes:
    """Pure-Python valid PDF 1.4 fallback when ReportLab is unavailable in lightweight test environments."""
    content_ops = ["BT", "/F1 10 Tf", "48 760 Td", "14 TL"]
    for idx, line in enumerate(lines[:48]):
        safe = _escape_pdf_text(line[:96])
        if idx == 0:
            content_ops.append(f"({safe}) Tj")
        else:
            content_ops.append(f"T* ({safe}) Tj")
    content_ops.append("ET")
    stream = "\n".join(content_ops).encode("latin-1", errors="replace")

    objs: list[bytes] = [
        b"1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n",
        b"2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj\n",
        b"3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >> endobj\n",
        b"4 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> endobj\n",
        f"5 0 obj << /Length {len(stream)} >> stream\n".encode("ascii") + stream + b"\nendstream endobj\n",
    ]

    buf = io.BytesIO()
    buf.write(b"%PDF-1.4\n")
    offsets = [0]
    for obj in objs:
        offsets.append(buf.tell())
        buf.write(obj)
    xref_pos = buf.tell()
    buf.write(f"xref\n0 {len(offsets)}\n".encode("ascii"))
    buf.write(b"0000000000 65535 f \n")
    for off in offsets[1:]:
        buf.write(f"{off:010d} 00000 n \n".encode("ascii"))
    buf.write(
        f"trailer << /Size {len(offsets)} /Root 1 0 R >>\nstartxref\n{xref_pos}\n%%EOF\n".encode("ascii")
    )
    return buf.getvalue()


def _escape_xml(value: str) -> str:
    return (
        str(value)
        .replace("&", "&amp;")
        .replace("<", "&lt;")
        .replace(">", "&gt;")
    )


def generate_inspection_pdf(
    *,
    report_number: str,
    inspection_id: str,
    battery_serial: str,
    owner_name: str,
    owner_email: str,
    model_version: str,
    overall_status: str,
    polarity_status: str | None,
    orientation_summary: str | None,
    inference_ms: float,
    created_at: str,
    detections: list[dict[str, Any]],
    photo_bytes: bytes | None = None,
    battery_health_records: list[dict[str, Any]] | None = None,
) -> bytes:
    warnings: list[str] = []
    for d in detections:
        st = str(d.get("verification_status", ""))
        if st in ("INCORRECT_ORIENTATION", "MISSING", "REVERSED", "LOW_CONFIDENCE"):
            warnings.append(
                f"{d.get('class_name', 'component')}: {st} (confidence={float(d.get('confidence', 0)) * 100:.1f}%)"
            )
    if polarity_status == "REVERSED":
        warnings.append("Critical: Reverse polarity indicated on terminal detection.")

    try:
        from reportlab.lib import colors
        from reportlab.lib.pagesizes import letter
        from reportlab.lib.styles import ParagraphStyle, getSampleStyleSheet
        from reportlab.lib.units import inch
        from reportlab.platypus import Image as RLImage, Paragraph, SimpleDocTemplate, Spacer, Table, TableStyle

        buf = io.BytesIO()
        doc = SimpleDocTemplate(buf, pagesize=letter, topMargin=0.6 * inch, bottomMargin=0.6 * inch)
        styles = getSampleStyleSheet()
        title_style = ParagraphStyle(
            "BGTitle",
            parent=styles["Heading1"],
            fontSize=18,
            textColor=colors.HexColor("#06B6D4"),
            spaceAfter=6,
        )
        sub_style = ParagraphStyle("BGSub", parent=styles["Normal"], fontSize=9, textColor=colors.HexColor("#475569"))

        story: list[Any] = [
            Paragraph("BATTGUARD EDGE — BATTERY INSPECTION REPORT", title_style),
            Paragraph("Intelligent Verification. Safer Assembly. Complete Traceability.", sub_style),
            Spacer(1, 12),
        ]

        meta_rows = [
            ["Report Number", report_number, "Inspection ID", inspection_id],
            ["Battery Serial", battery_serial or "N/A", "Final Status", overall_status],
            ["Operator / User", f"{owner_name} ({owner_email})", "Model Version", model_version or "unknown"],
            ["Polarity Check", polarity_status or "Not reported", "Inference Latency", f"{inference_ms:.1f} ms"],
            ["Orientation Summary", orientation_summary or "See detections", "Timestamp (UTC)", created_at],
        ]
        meta_table = Table(meta_rows, colWidths=[1.35 * inch, 2.25 * inch, 1.3 * inch, 2.1 * inch])
        meta_table.setStyle(
            TableStyle(
                [
                    ("BACKGROUND", (0, 0), (0, -1), colors.HexColor("#F1F5F9")),
                    ("BACKGROUND", (2, 0), (2, -1), colors.HexColor("#F1F5F9")),
                    ("GRID", (0, 0), (-1, -1), 0.5, colors.HexColor("#CBD5E1")),
                    ("FONTSIZE", (0, 0), (-1, -1), 8.5),
                    ("FONTNAME", (0, 0), (0, -1), "Helvetica-Bold"),
                    ("FONTNAME", (2, 0), (2, -1), "Helvetica-Bold"),
                    ("VALIGN", (0, 0), (-1, -1), "MIDDLE"),
                    ("TOPPADDING", (0, 0), (-1, -1), 5),
                    ("BOTTOMPADDING", (0, 0), (-1, -1), 5),
                ]
            )
        )
        story.append(meta_table)
        story.append(Spacer(1, 14))

        if photo_bytes:
            try:
                img_buf = io.BytesIO(photo_bytes)
                img = RLImage(img_buf, width=4.8 * inch, height=2.7 * inch, kind="proportional")
                story.append(Paragraph("Captured Inspection Image", styles["Heading3"]))
                story.append(Spacer(1, 4))
                story.append(img)
                story.append(Spacer(1, 14))
            except Exception:
                pass

        story.append(Paragraph("Detected Components &amp; Verification", styles["Heading3"]))
        story.append(Spacer(1, 4))
        det_rows = [["Component", "Confidence", "Angle (deg)", "Expected", "Status"]]
        if detections:
            for d in detections:
                det_rows.append(
                    [
                        str(d.get("class_name", "unknown")),
                        f"{float(d.get('confidence', 0)) * 100:.1f}%",
                        f"{d['orientation_deg']:.1f}" if d.get("orientation_deg") is not None else "N/A",
                        f"{d['expected_angle_deg']:.1f}" if d.get("expected_angle_deg") is not None else "N/A",
                        str(d.get("verification_status", "UNKNOWN")),
                    ]
                )
        else:
            det_rows.append(["No detections recorded", "—", "—", "—", "—"])

        det_table = Table(det_rows, colWidths=[2.1 * inch, 1.0 * inch, 1.0 * inch, 0.9 * inch, 2.0 * inch])
        det_table.setStyle(
            TableStyle(
                [
                    ("BACKGROUND", (0, 0), (-1, 0), colors.HexColor("#0F172A")),
                    ("TEXTCOLOR", (0, 0), (-1, 0), colors.white),
                    ("FONTNAME", (0, 0), (-1, 0), "Helvetica-Bold"),
                    ("GRID", (0, 0), (-1, -1), 0.4, colors.HexColor("#CBD5E1")),
                    ("FONTSIZE", (0, 0), (-1, -1), 8.5),
                    ("TOPPADDING", (0, 0), (-1, -1), 4),
                    ("BOTTOMPADDING", (0, 0), (-1, -1), 4),
                ]
            )
        )
        story.append(det_table)
        story.append(Spacer(1, 12))

        story.append(Paragraph("Defects &amp; Warnings", styles["Heading3"]))
        story.append(Spacer(1, 4))
        if warnings:
            for w in warnings:
                story.append(Paragraph(f"• {_escape_xml(w)}", styles["Normal"]))
        else:
            story.append(Paragraph("No orientation, polarity, or low-confidence warnings flagged.", sub_style))
        story.append(Spacer(1, 12))

        if battery_health_records:
            story.append(Paragraph("Measured Battery Parameters (Verified Records)", styles["Heading3"]))
            story.append(Spacer(1, 4))
            bh_rows = [["Measured At", "Voltage (V)", "Temp (C)", "Capacity (mAh)", "SOC %", "SOH %", "Source"]]
            for r in battery_health_records[:5]:
                bh_rows.append(
                    [
                        str(r.get("measured_at", ""))[:19],
                        f"{r['voltage_v']:.2f}" if r.get("voltage_v") is not None else "N/A",
                        f"{r['temperature_c']:.1f}" if r.get("temperature_c") is not None else "N/A",
                        f"{r['capacity_mah']:.0f}" if r.get("capacity_mah") is not None else "N/A",
                        f"{r['soc_pct']:.1f}" if r.get("soc_pct") is not None else "N/A",
                        f"{r['soh_pct']:.1f}" if r.get("soh_pct") is not None else "N/A",
                        str(r.get("measurement_source", ""))[:18],
                    ]
                )
            bh_table = Table(
                bh_rows,
                colWidths=[1.35 * inch, 0.85 * inch, 0.75 * inch, 0.95 * inch, 0.65 * inch, 0.65 * inch, 1.8 * inch],
            )
            bh_table.setStyle(
                TableStyle(
                    [
                        ("BACKGROUND", (0, 0), (-1, 0), colors.HexColor("#1E293B")),
                        ("TEXTCOLOR", (0, 0), (-1, 0), colors.white),
                        ("FONTNAME", (0, 0), (-1, 0), "Helvetica-Bold"),
                        ("GRID", (0, 0), (-1, -1), 0.4, colors.HexColor("#CBD5E1")),
                        ("FONTSIZE", (0, 0), (-1, -1), 7.5),
                        ("TOPPADDING", (0, 0), (-1, -1), 3),
                        ("BOTTOMPADDING", (0, 0), (-1, -1), 3),
                    ]
                )
            )
            story.append(bh_table)
            story.append(Spacer(1, 12))

        story.append(
            Paragraph(
                "Note: Electrical battery metrics (voltage, temperature, capacity, SOC, SOH) are included only when measured by validated hardware or sensors.",
                sub_style,
            )
        )

        doc.build(story)
        return buf.getvalue()
    except ImportError:
        lines = [
            "BATTGUARD EDGE - BATTERY INSPECTION REPORT",
            f"Report Number: {report_number}",
            f"Inspection ID: {inspection_id}",
            f"Battery Serial: {battery_serial or 'N/A'}",
            f"User: {owner_name} ({owner_email})",
            f"Final Status: {overall_status}",
            f"Model Version: {model_version or 'unknown'}",
            f"Polarity Status: {polarity_status or 'Not reported'}",
            f"Orientation Summary: {orientation_summary or 'See detections'}",
            f"Inference Time: {inference_ms:.1f} ms",
            f"Timestamp: {created_at}",
            "--- Detections ---",
        ]
        for d in detections:
            lines.append(
                f"{d.get('class_name')} | conf={float(d.get('confidence', 0)) * 100:.1f}% | status={d.get('verification_status')}"
            )
        if not detections:
            lines.append("No detections returned above confidence threshold.")
        if warnings:
            lines.append("--- Defects & Warnings ---")
            lines.extend(warnings)
        if battery_health_records:
            lines.append("--- Measured Battery Parameters ---")
            for r in battery_health_records[:5]:
                lines.append(
                    f"V={r.get('voltage_v')} T={r.get('temperature_c')} SOC={r.get('soc_pct')} SOH={r.get('soh_pct')} src={r.get('measurement_source')}"
                )
        return _build_minimal_pdf(lines)
