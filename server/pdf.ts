import PDFDocument from 'pdfkit';
import type { GroqBatteryAnalysisResult } from './groqVision';

export interface PdfDetectionItem {
  class_name: string;
  confidence: number;
  verification_status: string;
}

export interface PdfBatteryHealthItem {
  voltage_v: number | null;
  temperature_c: number | null;
  soc_pct: number | null;
  soh_pct: number | null;
  measurement_source: string;
}

function safePdfText(value: string | null | undefined): string {
  if (!value) return '';
  return String(value)
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/[\u2013\u2014]/g, '-')
    .replace(/\u2022/g, '*')
    .replace(/\u00B0/g, ' deg')
    .replace(/[^\x09\x0A\x0D\x20-\x7E\xA0-\xFF]/g, '');
}

function isPdfKitNativeImage(buf: Buffer): boolean {
  if (!buf || buf.length < 8) return false;
  const isJpeg = buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
  const isPng =
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47 &&
    buf[4] === 0x0d &&
    buf[5] === 0x0a &&
    buf[6] === 0x1a &&
    buf[7] === 0x0a;
  return isJpeg || isPng;
}

export function generateInspectionPdf(input: {
  reportNumber: string;
  inspectionId: string;
  batterySerial: string;
  ownerName: string;
  ownerEmail: string;
  modelVersion: string;
  overallStatus: string;
  polarityStatus?: string | null;
  orientationSummary?: string | null;
  inferenceMs: number;
  createdAt: string;
  detections: PdfDetectionItem[];
  recommendations?: string[];
  batteryHealthRecords?: PdfBatteryHealthItem[];
  imageBuffer?: Buffer | null;
  imageFilename?: string | null;
}): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    try {
      const doc = new PDFDocument({
        size: 'LETTER',
        margins: { top: 44, bottom: 44, left: 48, right: 48 },
        info: {
          Title: safePdfText(`BattGuard Edge Inspection Report - ${input.reportNumber}`),
          Author: 'Smart Battery Assembly Guardian',
          Subject: 'Battery Assembly Inspection Report',
        },
      });

      const chunks: Buffer[] = [];
      doc.on('data', (chunk: Buffer) => chunks.push(chunk));
      doc.on('end', () => resolve(Buffer.concat(chunks)));
      doc.on('error', (err: Error) => reject(err));

      const pageWidth = doc.page.width - doc.page.margins.left - doc.page.margins.right;
      const startX = doc.page.margins.left;

      // Header band
      doc.rect(startX, 44, pageWidth, 64).fill('#0A101D');
      doc.fillColor('#E6EDF7').font('Helvetica-Bold').fontSize(15).text('BATTGUARD EDGE', startX + 14, 56);
      doc
        .fillColor('#38BDF8')
        .font('Helvetica')
        .fontSize(9.5)
        .text('BATTERY INSPECTION REPORT', startX + 14, 76);

      doc.fillColor('#94A3B8').font('Helvetica').fontSize(8.5);
      doc.text(safePdfText(`Report: ${input.reportNumber}`), startX + 14, 56, { width: pageWidth - 28, align: 'right' });
      doc.text(safePdfText(`Date (UTC): ${input.createdAt}`), startX + 14, 70, { width: pageWidth - 28, align: 'right' });
      doc.text(safePdfText(`Model: ${input.modelVersion || 'unknown'}`), startX + 14, 84, { width: pageWidth - 28, align: 'right' });

      doc.y = 122;

      const statusColor =
        input.overallStatus === 'PASS' ? '#059669' : input.overallStatus === 'FAIL' ? '#DC2626' : '#D97706';

      // Summary card
      doc.rect(startX, doc.y, pageWidth, 66).fillAndStroke('#F8FAFC', '#CBD5E1');
      const boxY = doc.y + 10;

      doc.fillColor('#475569').font('Helvetica').fontSize(7.5).text('FINAL STATUS', startX + 12, boxY);
      doc.fillColor(statusColor).font('Helvetica-Bold').fontSize(13).text(safePdfText(input.overallStatus), startX + 12, boxY + 12);

      doc.fillColor('#475569').font('Helvetica').fontSize(7.5).text('BATTERY SERIAL', startX + 150, boxY);
      doc.fillColor('#0F172A').font('Helvetica-Bold').fontSize(10).text(safePdfText(input.batterySerial || 'N/A').slice(0, 28), startX + 150, boxY + 13);

      doc.fillColor('#475569').font('Helvetica').fontSize(7.5).text('INFERENCE TIME', startX + 350, boxY);
      doc.fillColor('#0F172A').font('Helvetica-Bold').fontSize(10).text(`${Number(input.inferenceMs || 0).toFixed(0)} ms`, startX + 350, boxY + 13);

      doc
        .fillColor('#475569')
        .font('Helvetica')
        .fontSize(8)
        .text(
          safePdfText(`Inspection ID: ${input.inspectionId}  |  User: ${input.ownerName} (${input.ownerEmail})`),
          startX + 12,
          boxY + 38,
          { width: pageWidth - 24 }
        );

      doc.y = boxY + 68;

      if (input.polarityStatus) {
        doc
          .fillColor('#334155')
          .font('Helvetica-Bold')
          .fontSize(8.8)
          .text(safePdfText(input.polarityStatus), startX, doc.y, { width: pageWidth });
        doc.y += 10;
      }

      // Embedded photograph
      if (input.imageBuffer && input.imageBuffer.length > 0) {
        ensureSpace(doc, 210);
        doc.fillColor('#0F172A').font('Helvetica-Bold').fontSize(10.5).text('INSPECTED PHOTOGRAPH', startX, doc.y);
        if (input.imageFilename) {
          doc
            .fillColor('#64748B')
            .font('Helvetica')
            .fontSize(8)
            .text(safePdfText(`File: ${input.imageFilename}`), startX, doc.y + 1, { width: pageWidth, align: 'right' });
        }
        doc.y += 16;

        const imgBoxHeight = 185;
        doc.rect(startX, doc.y, pageWidth, imgBoxHeight).fillAndStroke('#0F172A', '#334155');
        let embedded = false;
        if (isPdfKitNativeImage(input.imageBuffer)) {
          try {
            doc.image(input.imageBuffer, startX + 8, doc.y + 8, {
              fit: [pageWidth - 16, imgBoxHeight - 16],
              align: 'center',
              valign: 'center',
            });
            embedded = true;
          } catch {
            embedded = false;
          }
        }
        if (!embedded) {
          doc
            .fillColor('#CBD5E1')
            .font('Helvetica')
            .fontSize(9)
            .text(
              'Image format (e.g., WebP) could not be embedded natively in PDF stream. Original image remains stored securely.',
              startX + 18,
              doc.y + 80,
              { width: pageWidth - 36, align: 'center' }
            );
        }
        doc.y += imgBoxHeight + 14;
      }

      const writeHeading = (title: string) => {
        ensureSpace(doc, 38);
        doc.fillColor('#0F172A').font('Helvetica-Bold').fontSize(10.5).text(title, startX, doc.y);
        doc.moveTo(startX, doc.y + 14).lineTo(startX + pageWidth, doc.y + 14).stroke('#CBD5E1');
        doc.y += 20;
      };

      // AI observations / summary
      writeHeading('AI OBSERVATIONS & SUMMARY');
      doc
        .fillColor('#1E293B')
        .font('Helvetica')
        .fontSize(9.4)
        .text(safePdfText(input.orientationSummary || 'See detected anomalies and verification statuses below.'), startX, doc.y, {
          width: pageWidth,
        });
      doc.y += 12;

      // Detections / defects
      writeHeading(`DETECTIONS & DEFECTS (${input.detections.length})`);
      if (input.detections.length === 0) {
        doc
          .fillColor('#065F46')
          .font('Helvetica')
          .fontSize(9.2)
          .text('No defects or anomalies returned for this inspection.', startX, doc.y, { width: pageWidth });
        doc.y += 14;
      } else {
        for (const d of input.detections) {
          ensureSpace(doc, 26);
          const confLabel = Number.isFinite(d.confidence) && d.confidence > 0 ? `${(d.confidence * 100).toFixed(1)}%` : 'N/A';
          const line = `${safePdfText(d.class_name)}  |  Status: ${safePdfText(d.verification_status)}  |  Confidence: ${confLabel}`;
          doc.rect(startX, doc.y, pageWidth, 22).fillAndStroke('#F8FAFC', '#E2E8F0');
          doc.fillColor('#0F172A').font('Helvetica').fontSize(8.8).text(line, startX + 10, doc.y + 7, { width: pageWidth - 20 });
          doc.y += 26;
        }
      }

      if (input.recommendations && input.recommendations.length > 0) {
        writeHeading('RECOMMENDATIONS');
        input.recommendations.forEach((rec, idx) => {
          const line = `${idx + 1}. ${safePdfText(rec)}`;
          const h = doc.heightOfString(line, { width: pageWidth });
          ensureSpace(doc, h + 6);
          doc.fillColor('#1E293B').font('Helvetica').fontSize(9).text(line, startX, doc.y, { width: pageWidth });
          doc.y += 5;
        });
      }

      if (input.batteryHealthRecords && input.batteryHealthRecords.length > 0) {
        writeHeading('MEASURED BATTERY PARAMETERS');
        for (const r of input.batteryHealthRecords.slice(0, 5)) {
          ensureSpace(doc, 18);
          doc
            .fillColor('#1E293B')
            .font('Helvetica')
            .fontSize(8.8)
            .text(
              safePdfText(
                `Voltage: ${r.voltage_v ?? 'N/A'} V  |  Temp: ${r.temperature_c ?? 'N/A'} C  |  SOC: ${r.soc_pct ?? 'N/A'}%  |  SOH: ${r.soh_pct ?? 'N/A'}%  |  Source: ${r.measurement_source}`
              ),
              startX,
              doc.y,
              { width: pageWidth }
            );
          doc.y += 14;
        }
      }

      ensureSpace(doc, 30);
      doc.y += 8;
      doc
        .fillColor('#64748B')
        .font('Helvetica')
        .fontSize(7.8)
        .text(
          'Advisory Notice: Automated vision inspection is a visual screening aid only and does not replace qualified physical, electrical, or polarity verification.',
          startX,
          doc.y,
          { width: pageWidth }
        );

      doc.end();
    } catch (err) {
      reject(err);
    }
  });
}

function ensureSpace(doc: PDFKit.PDFDocument, neededHeight: number): void {
  if (doc.y + neededHeight > doc.page.height - doc.page.margins.bottom) {
    doc.addPage();
  }
}

function readRasterDimensions(buf: Buffer): { width: number; height: number } | null {
  try {
    if (!buf || buf.length < 24) return null;
    // PNG IHDR
    if (
      buf[0] === 0x89 &&
      buf[1] === 0x50 &&
      buf[2] === 0x4e &&
      buf[3] === 0x47 &&
      buf.subarray(12, 16).toString('ascii') === 'IHDR'
    ) {
      const width = buf.readUInt32BE(16);
      const height = buf.readUInt32BE(20);
      return width > 0 && height > 0 ? { width, height } : null;
    }
    // JPEG SOF markers
    if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
      let offset = 2;
      while (offset + 4 <= buf.length) {
        if (rawByte(buf, offset) !== 0xff) {
          offset += 1;
          continue;
        }
        while (offset < buf.length && buf[offset] === 0xff) offset += 1;
        if (offset >= buf.length) break;
        const marker = buf[offset];
        offset += 1;
        if (marker === 0xd8 || marker === 0xd9 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
          continue;
        }
        if (offset + 2 > buf.length) break;
        const segLen = buf.readUInt16BE(offset);
        if (segLen < 2 || offset + segLen > buf.length) break;
        if (
          marker >= 0xc0 &&
          marker <= 0xcf &&
          marker !== 0xc4 &&
          marker !== 0xc8 &&
          marker !== 0xcc
        ) {
          if (offset + 7 > buf.length) return null;
          const height = buf.readUInt16BE(offset + 3);
          const width = buf.readUInt16BE(offset + 5);
          return width > 0 && height > 0 ? { width, height } : null;
        }
        offset += segLen;
      }
    }
    return null;
  } catch {
    return null;
  }
}

function rawByte(buf: Buffer, i: number): number {
  return buf[i] ?? 0;
}

function computeFittedImageRect(
  boxX: number,
  boxY: number,
  boxW: number,
  boxH: number,
  mediaW: number,
  mediaH: number
): { left: number; top: number; width: number; height: number } {
  if (boxW <= 0 || boxH <= 0 || mediaW <= 0 || mediaH <= 0) {
    return { left: boxX, top: boxY, width: Math.max(0, boxW), height: Math.max(0, boxH) };
  }
  const boxRatio = boxW / boxH;
  const mediaRatio = mediaW / mediaH;
  if (mediaRatio > boxRatio) {
    const w = boxW;
    const h = boxW / mediaRatio;
    return { left: boxX, top: boxY + (boxH - h) / 2, width: w, height: h };
  }
  const h = boxH;
  const w = boxH * mediaRatio;
  return { left: boxX + (boxW - w) / 2, top: boxY, width: w, height: h };
}

function isLocalizedBoxCoords(
  box: { x: number; y: number; width: number; height: number } | null | undefined
): box is { x: number; y: number; width: number; height: number } {
  if (!box) return false;
  const { x, y, width, height } = box;
  if (![x, y, width, height].every((n) => Number.isFinite(n))) return false;
  if (width < 0.02 || height < 0.02 || width > 1 || height > 1) return false;
  if (x < 0 || y < 0 || x >= 1 || y >= 1) return false;
  if (width > 0.96 && height > 0.96) return false;
  return true;
}

export function generateGroqBatteryReportPdf(input: {
  analysis: GroqBatteryAnalysisResult;
  imageBuffer?: Buffer | null;
  imageFilename?: string | null;
}): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    try {
      const doc = new PDFDocument({
        size: 'LETTER',
        margins: { top: 44, bottom: 44, left: 48, right: 48 },
        info: {
          Title: `Smart Battery Assembly Guardian Report - ${input.analysis.analysis_id}`,
          Author: 'Smart Battery Assembly Guardian',
          Subject: 'Groq Vision AI Battery Inspection Report',
        },
      });

      const chunks: Buffer[] = [];
      doc.on('data', (chunk: Buffer) => chunks.push(chunk));
      doc.on('end', () => resolve(Buffer.concat(chunks)));
      doc.on('error', (err: Error) => reject(err));

      const pageWidth = doc.page.width - doc.page.margins.left - doc.page.margins.right;
      const startX = doc.page.margins.left;
      const componentsList = Array.isArray(input.analysis.components) ? input.analysis.components : [];
      const a: GroqBatteryAnalysisResult = {
        ...input.analysis,
        analysis_id: safePdfText(input.analysis.analysis_id),
        model: safePdfText(input.analysis.model),
        battery_serial: input.analysis.battery_serial ? safePdfText(input.analysis.battery_serial) : null,
        inspection_summary: safePdfText(input.analysis.inspection_summary),
        human_review_reason: safePdfText(input.analysis.human_review_reason),
        localization_note: safePdfText(
          input.analysis.localization_note ||
            'VLM-assisted approximate visual localization via Groq Vision (not a calibrated YOLO/industrial detector).'
        ),
        detected_components: input.analysis.detected_components.map((c) => safePdfText(c)),
        components: componentsList.map((c) => ({
          ...c,
          name: safePdfText(c.name),
          defect_description: c.defect_description ? safePdfText(c.defect_description) : null,
        })),
        detected_defects: input.analysis.detected_defects.map((d) => ({
          ...d,
          name: safePdfText(d.name),
          location: safePdfText(d.location),
          explanation: safePdfText(d.explanation),
        })),
        recommendations: input.analysis.recommendations.map((r) => safePdfText(r)),
      };

      const overallCondition: 'OK' | 'DEFECT' | 'NEEDS_REVIEW' =
        a.overall_status === 'OK' || a.overall_status === 'DEFECT' || a.overall_status === 'NEEDS_REVIEW'
          ? a.overall_status
          : a.inspection_status === 'POTENTIALLY_OK'
            ? 'OK'
            : a.inspection_status === 'DEFECT_SUSPECTED'
              ? 'DEFECT'
              : 'NEEDS_REVIEW';

      // Top dark aerospace header band
      doc.rect(startX, 44, pageWidth, 64).fill('#0A101D');
      doc
        .fillColor('#E6EDF7')
        .font('Helvetica-Bold')
        .fontSize(15)
        .text('SMART BATTERY ASSEMBLY GUARDIAN', startX + 14, 56);
      doc
        .fillColor('#38BDF8')
        .font('Helvetica')
        .fontSize(9.5)
        .text('GROQ VISION AI — BATTERY INSPECTION REPORT', startX + 14, 76);

      doc
        .fillColor('#94A3B8')
        .font('Helvetica')
        .fontSize(8.5)
        .text(`Report ID: ${a.analysis_id}`, startX + 14, 56, {
          width: pageWidth - 28,
          align: 'right',
        });
      doc.text(`Date (UTC): ${new Date(a.analyzed_at || Date.now()).toISOString()}`, startX + 14, 70, {
        width: pageWidth - 28,
        align: 'right',
      });
      doc.text(`AI Model: ${a.model}`, startX + 14, 84, {
        width: pageWidth - 28,
        align: 'right',
      });

      doc.y = 122;

      // Metadata grid
      const statusColor =
        overallCondition === 'OK' ? '#059669' : overallCondition === 'DEFECT' ? '#DC2626' : '#D97706';

      doc.rect(startX, doc.y, pageWidth, 56).fillAndStroke('#F8FAFC', '#CBD5E1');
      const boxY = doc.y + 10;

      doc.fillColor('#475569').font('Helvetica').fontSize(8).text('OVERALL RESULT', startX + 12, boxY);
      doc.fillColor(statusColor).font('Helvetica-Bold').fontSize(12.5).text(overallCondition, startX + 12, boxY + 13);

      doc.fillColor('#475569').font('Helvetica').fontSize(8).text('IMAGE QUALITY', startX + 145, boxY);
      doc.fillColor('#0F172A').font('Helvetica-Bold').fontSize(11).text(a.image_quality, startX + 145, boxY + 13);

      doc.fillColor('#475569').font('Helvetica').fontSize(8).text('MODEL CONFIDENCE', startX + 250, boxY);
      doc
        .fillColor('#0F172A')
        .font('Helvetica-Bold')
        .fontSize(10.5)
        .text(
          a.confidence !== null ? `${(a.confidence * 100).toFixed(1)}%` : 'Not provided',
          startX + 250,
          boxY + 14
        );

      doc.fillColor('#475569').font('Helvetica').fontSize(8).text('BATTERY SERIAL', startX + 380, boxY);
      doc
        .fillColor('#0F172A')
        .font('Helvetica-Bold')
        .fontSize(9.5)
        .text((a.battery_serial || 'N/A').slice(0, 22), startX + 380, boxY + 14);

      doc.y = boxY + 56;

      // Prominent Human Review Warning Box
      const reviewTitle = a.human_review_required
        ? 'HUMAN REVIEW REQUIRED BEFORE CLEARANCE'
        : 'HUMAN VERIFICATION ADVISORY';
      const reviewBg = a.human_review_required ? '#FEF2F2' : '#FFFBEB';
      const reviewBorder = a.human_review_required ? '#EF4444' : '#F59E0B';
      const reviewText = a.human_review_required ? '#991B1B' : '#92400E';

      const reviewReasonHeight = doc.heightOfString(a.human_review_reason, { width: pageWidth - 24 });
      const reviewBoxHeight = Math.max(44, reviewReasonHeight + 26);
      doc.rect(startX, doc.y, pageWidth, reviewBoxHeight).fillAndStroke(reviewBg, reviewBorder);
      doc
        .fillColor(reviewText)
        .font('Helvetica-Bold')
        .fontSize(9.5)
        .text(reviewTitle, startX + 12, doc.y + 8);
      doc
        .fillColor('#1E293B')
        .font('Helvetica')
        .fontSize(8.8)
        .text(a.human_review_reason, startX + 12, doc.y + 22, { width: pageWidth - 24 });

      doc.y += reviewBoxHeight + 14;

      // Collect localized overlay boxes for the Annotated Image panel
      const localizedBoxes: {
        name: string;
        status: 'OK' | 'DEFECT' | 'NEEDS_REVIEW';
        confidence: number | null;
        box: { x: number; y: number; width: number; height: number };
      }[] = [];
      const seenBoxNames = new Set<string>();
      for (const comp of a.components ?? []) {
        seenBoxNames.add(comp.name.toLowerCase());
        if (isLocalizedBoxCoords(comp.bounding_box)) {
          localizedBoxes.push({
            name: comp.name,
            status: comp.status,
            confidence: comp.confidence,
            box: comp.bounding_box,
          });
        }
      }
      for (const defect of a.detected_defects) {
        if (seenBoxNames.has(defect.name.toLowerCase())) continue;
        const dBox =
          defect.bounding_box ??
          (defect.bbox_xyxy && defect.bbox_xyxy.length === 4
            ? {
                x: defect.bbox_xyxy[0],
                y: defect.bbox_xyxy[1],
                width: defect.bbox_xyxy[2] - defect.bbox_xyxy[0],
                height: defect.bbox_xyxy[3] - defect.bbox_xyxy[1],
              }
            : null);
        if (isLocalizedBoxCoords(dBox)) {
          localizedBoxes.push({
            name: defect.name,
            status: defect.severity === 'HIGH' || defect.severity === 'MEDIUM' ? 'DEFECT' : 'NEEDS_REVIEW',
            confidence: a.confidence,
            box: dBox,
          });
        }
      }

      // Dual Visual Panel: Original Battery Photograph + Annotated Battery Photograph
      if (input.imageBuffer && input.imageBuffer.length > 0) {
        ensureSpace(doc, 224);
        const colGap = 12;
        const colWidth = (pageWidth - colGap) / 2;
        const imgBoxHeight = 178;
        const headerY = doc.y;

        doc.fillColor('#0F172A').font('Helvetica-Bold').fontSize(9.5).text('ORIGINAL BATTERY IMAGE', startX, headerY);
        doc
          .fillColor('#0F172A')
          .font('Helvetica-Bold')
          .fontSize(9.5)
          .text('ANNOTATED DETECTION IMAGE', startX + colWidth + colGap, headerY);

        if (input.imageFilename) {
          doc
            .fillColor('#64748B')
            .font('Helvetica')
            .fontSize(7.5)
            .text(`File: ${safePdfText(input.imageFilename)}`, startX, headerY + 1, {
              width: pageWidth,
              align: 'right',
            });
        }

        const boxTop = headerY + 14;
        const leftX = startX;
        const rightX = startX + colWidth + colGap;

        doc.rect(leftX, boxTop, colWidth, imgBoxHeight).fillAndStroke('#0F172A', '#334155');
        doc.rect(rightX, boxTop, colWidth, imgBoxHeight).fillAndStroke('#0F172A', '#334155');

        let embedded = false;
        const pad = 6;
        if (isPdfKitNativeImage(input.imageBuffer)) {
          try {
            doc.image(input.imageBuffer, leftX + pad, boxTop + pad, {
              fit: [colWidth - pad * 2, imgBoxHeight - pad * 2],
              align: 'center',
              valign: 'center',
            });
            doc.image(input.imageBuffer, rightX + pad, boxTop + pad, {
              fit: [colWidth - pad * 2, imgBoxHeight - pad * 2],
              align: 'center',
              valign: 'center',
            });
            embedded = true;
          } catch {
            embedded = false;
          }
        }

        if (embedded) {
          const dims = readRasterDimensions(input.imageBuffer);
          if (dims && localizedBoxes.length > 0) {
            const fitted = computeFittedImageRect(
              rightX + pad,
              boxTop + pad,
              colWidth - pad * 2,
              imgBoxHeight - pad * 2,
              dims.width,
              dims.height
            );

            for (const item of localizedBoxes) {
              const bx = fitted.left + item.box.x * fitted.width;
              const by = fitted.top + item.box.y * fitted.height;
              const bw = Math.max(4, Math.min(fitted.width - item.box.x * fitted.width, item.box.width * fitted.width));
              const bh = Math.max(4, Math.min(fitted.height - item.box.y * fitted.height, item.box.height * fitted.height));

              const stroke =
                item.status === 'OK' ? '#10B981' : item.status === 'DEFECT' ? '#EF4444' : '#F59E0B';
              const tagBg =
                item.status === 'OK' ? '#064E3B' : item.status === 'DEFECT' ? '#7F1D1D' : '#78350F';

              doc.save();
              doc.lineWidth(1.4).strokeColor(stroke).rect(bx, by, bw, bh).stroke();

              const confLabel =
                typeof item.confidence === 'number' && Number.isFinite(item.confidence)
                  ? `${(item.confidence * 100).toFixed(1)}%`
                  : 'N/A';
              const tagText = `${item.name.slice(0, 22)} | ${confLabel} | ${item.status}`;
              doc.font('Helvetica-Bold').fontSize(5.8);
              const tagW = Math.min(colWidth - 8, doc.widthOfString(tagText) + 6);
              const tagH = 9;
              const tagY = by - tagH - 1 >= boxTop + 2 ? by - tagH - 1 : by + 1;
              const tagX = Math.max(rightX + 2, Math.min(bx, rightX + colWidth - tagW - 2));

              doc.rect(tagX, tagY, tagW, tagH).fill(tagBg);
              doc.fillColor('#F8FAFC').text(tagText, tagX + 3, tagY + 2, {
                width: tagW - 6,
                lineBreak: false,
              });
              doc.restore();
            }
          } else {
            doc
              .fillColor('#94A3B8')
              .font('Helvetica')
              .fontSize(7.2)
              .text(
                localizedBoxes.length === 0
                  ? 'No bounding boxes localized for this frame.'
                  : 'Annotation coordinates unavailable for image dimensions.',
                rightX + 8,
                boxTop + imgBoxHeight - 13,
                { width: colWidth - 16, align: 'center' }
              );
          }
        } else {
          const fallbackMsg =
            'Uploaded image could not be rasterized natively inside PDF stream. Use JPEG or PNG for inline rendering.';
          doc.fillColor('#CBD5E1').font('Helvetica').fontSize(8.2).text(fallbackMsg, leftX + 12, boxTop + 72, {
            width: colWidth - 24,
            align: 'center',
          });
          doc.fillColor('#CBD5E1').font('Helvetica').fontSize(8.2).text(fallbackMsg, rightX + 12, boxTop + 72, {
            width: colWidth - 24,
            align: 'center',
          });
        }

        doc.y = boxTop + imgBoxHeight + 14;
      }

      // Section Helper
      const writeSectionHeading = (title: string) => {
        ensureSpace(doc, 40);
        doc.fillColor('#0F172A').font('Helvetica-Bold').fontSize(10.5).text(title, startX, doc.y);
        doc.moveTo(startX, doc.y + 14).lineTo(startX + pageWidth, doc.y + 14).stroke('#CBD5E1');
        doc.y += 20;
      };

      // Detected Components & Confidence Summary
      const comps = a.components ?? [];
      const okCount = comps.filter((c) => c.status === 'OK').length;
      const defCount = comps.filter((c) => c.status === 'DEFECT').length;
      const revCount = comps.filter((c) => c.status === 'NEEDS_REVIEW').length;

      writeSectionHeading(`DETECTED COMPONENTS (${comps.length})`);
      doc
        .fillColor('#334155')
        .font('Helvetica-Bold')
        .fontSize(8.5)
        .text(
          `Total Identified: ${comps.length}   |   Verified OK: ${okCount}   |   Defects: ${defCount}   |   Needs Review: ${revCount}`,
          startX,
          doc.y,
          { width: pageWidth }
        );
      doc.y += 14;

      if (comps.length === 0) {
        if (a.detected_components.length === 0) {
          doc
            .fillColor('#64748B')
            .font('Helvetica-Oblique')
            .fontSize(9)
            .text('No components explicitly identified in this frame.', startX, doc.y);
          doc.y += 14;
        } else {
          doc
            .fillColor('#1E293B')
            .font('Helvetica')
            .fontSize(9)
            .text(a.detected_components.join(', '), startX, doc.y, { width: pageWidth });
          doc.y += 14;
        }
      } else {
        for (const comp of comps) {
          const descLine = comp.defect_description ? `Note: ${comp.defect_description}` : '';
          const descH = descLine ? doc.heightOfString(descLine, { width: pageWidth - 20 }) : 0;
          const rowH = Math.max(24, descLine ? descH + 22 : 24);
          ensureSpace(doc, rowH + 5);

          const stColor =
            comp.status === 'OK' ? '#059669' : comp.status === 'DEFECT' ? '#DC2626' : '#D97706';
          const confTxt =
            typeof comp.confidence === 'number' && Number.isFinite(comp.confidence)
              ? `${(comp.confidence * 100).toFixed(1)}%`
              : 'Not provided';
          const boxTxt = isLocalizedBoxCoords(comp.bounding_box) ? 'Localized bbox' : 'Unlocalized';

          doc.rect(startX, doc.y, pageWidth, rowH).fillAndStroke('#F8FAFC', '#E2E8F0');
          doc
            .fillColor('#0F172A')
            .font('Helvetica-Bold')
            .fontSize(9)
            .text(comp.name, startX + 10, doc.y + 6, { width: pageWidth - 190 });
          doc
            .fillColor(stColor)
            .font('Helvetica-Bold')
            .fontSize(8.2)
            .text(`${comp.status}  |  Conf: ${confTxt}  |  ${boxTxt}`, startX + 10, doc.y + 6, {
              width: pageWidth - 20,
              align: 'right',
            });
          if (descLine) {
            doc
              .fillColor('#334155')
              .font('Helvetica')
              .fontSize(8.2)
              .text(descLine, startX + 10, doc.y + 18, { width: pageWidth - 20 });
          }
          doc.y += rowH + 4;
        }
        doc.y += 4;
      }

      // Observations: Inspection Summary
      writeSectionHeading('OBSERVATIONS & SUMMARY');
      doc
        .fillColor('#1E293B')
        .font('Helvetica')
        .fontSize(9.4)
        .text(a.inspection_summary, startX, doc.y, { width: pageWidth });
      doc.y += 12;

      // Detected Defects & Severity
      writeSectionHeading(`DETECTED DEFECTS (${a.detected_defects.length})`);
      if (a.detected_defects.length === 0) {
        doc
          .fillColor('#065F46')
          .font('Helvetica')
          .fontSize(9.2)
          .text('No visible defects were reported in the analyzed photograph.', startX, doc.y, { width: pageWidth });
        doc.y += 18;
      } else {
        for (const defect of a.detected_defects) {
          const expHeight = doc.heightOfString(defect.explanation, { width: pageWidth - 20 });
          const rowHeight = Math.max(44, expHeight + 28);
          ensureSpace(doc, rowHeight + 8);

          const sevColor =
            defect.severity === 'HIGH'
              ? '#DC2626'
              : defect.severity === 'MEDIUM'
                ? '#D97706'
                : defect.severity === 'LOW'
                  ? '#2563EB'
                  : '#475569';

          doc.rect(startX, doc.y, pageWidth, rowHeight).fillAndStroke('#F8FAFC', '#CBD5E1');
          doc
            .fillColor('#0F172A')
            .font('Helvetica-Bold')
            .fontSize(9.5)
            .text(defect.name, startX + 10, doc.y + 8, { width: pageWidth - 110 });
          doc
            .fillColor(sevColor)
            .font('Helvetica-Bold')
            .fontSize(8.5)
            .text(`SEVERITY: ${defect.severity}`, startX + 10, doc.y + 8, {
              width: pageWidth - 20,
              align: 'right',
            });
          doc
            .fillColor('#475569')
            .font('Helvetica')
            .fontSize(8.2)
            .text(`Location: ${defect.location}`, startX + 10, doc.y + 21, { width: pageWidth - 20 });
          doc
            .fillColor('#1E293B')
            .font('Helvetica')
            .fontSize(8.8)
            .text(defect.explanation, startX + 10, doc.y + 33, { width: pageWidth - 20 });
          doc.y += rowHeight + 6;
        }
      }

      // Recommendations
      writeSectionHeading('AI RECOMMENDATIONS');
      a.recommendations.forEach((rec, idx) => {
        const line = `${idx + 1}. ${rec}`;
        const h = doc.heightOfString(line, { width: pageWidth });
        ensureSpace(doc, h + 6);
        doc.fillColor('#1E293B').font('Helvetica').fontSize(9.2).text(line, startX, doc.y, { width: pageWidth });
        doc.y += 6;
      });

      // Footer notice
      ensureSpace(doc, 32);
      doc.y += 6;
      doc
        .fillColor('#64748B')
        .font('Helvetica')
        .fontSize(7.8)
        .text(
          'Advisory Notice: Automated Groq Vision analysis is a visual screening aid only and does not replace qualified physical, electrical, or polarity inspection.',
          startX,
          doc.y,
          { width: pageWidth }
        );

      doc.end();
    } catch (err) {
      reject(err);
    }
  });
}
