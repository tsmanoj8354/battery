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
      const a: GroqBatteryAnalysisResult = {
        ...input.analysis,
        analysis_id: safePdfText(input.analysis.analysis_id),
        model: safePdfText(input.analysis.model),
        battery_serial: input.analysis.battery_serial ? safePdfText(input.analysis.battery_serial) : null,
        inspection_summary: safePdfText(input.analysis.inspection_summary),
        human_review_reason: safePdfText(input.analysis.human_review_reason),
        detected_components: input.analysis.detected_components.map((c) => safePdfText(c)),
        detected_defects: input.analysis.detected_defects.map((d) => ({
          ...d,
          name: safePdfText(d.name),
          location: safePdfText(d.location),
          explanation: safePdfText(d.explanation),
        })),
        recommendations: input.analysis.recommendations.map((r) => safePdfText(r)),
      };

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
        a.inspection_status === 'POTENTIALLY_OK'
          ? '#059669'
          : a.inspection_status === 'DEFECT_SUSPECTED'
            ? '#DC2626'
            : '#D97706';

      doc.rect(startX, doc.y, pageWidth, 56).fillAndStroke('#F8FAFC', '#CBD5E1');
      const boxY = doc.y + 10;

      doc.fillColor('#475569').font('Helvetica').fontSize(8).text('INSPECTION STATUS', startX + 12, boxY);
      doc.fillColor(statusColor).font('Helvetica-Bold').fontSize(12).text(a.inspection_status, startX + 12, boxY + 13);

      doc.fillColor('#475569').font('Helvetica').fontSize(8).text('IMAGE QUALITY', startX + 185, boxY);
      doc.fillColor('#0F172A').font('Helvetica-Bold').fontSize(11).text(a.image_quality, startX + 185, boxY + 13);

      doc.fillColor('#475569').font('Helvetica').fontSize(8).text('MODEL CONFIDENCE', startX + 290, boxY);
      doc
        .fillColor('#0F172A')
        .font('Helvetica-Bold')
        .fontSize(10.5)
        .text(
          a.confidence !== null ? `${(a.confidence * 100).toFixed(1)}%` : 'Not provided by model',
          startX + 290,
          boxY + 14
        );

      if (a.battery_serial) {
        doc.fillColor('#475569').font('Helvetica').fontSize(8).text('BATTERY SERIAL', startX + 415, boxY);
        doc
          .fillColor('#0F172A')
          .font('Helvetica-Bold')
          .fontSize(9.5)
          .text(a.battery_serial.slice(0, 22), startX + 415, boxY + 14);
      }

      doc.y = boxY + 56;

      // Prominent Human Review Warning Box
      const reviewTitle = a.human_review_required
        ? 'HUMAN REVIEW REQUIRED BEFORE CLEARANCE'
        : 'HUMAN VERIFICATION ADVISORY';
      const reviewBg = a.human_review_required ? '#FEF2F2' : '#FFFBEB';
      const reviewBorder = a.human_review_required ? '#EF4444' : '#F59E0B';
      const reviewText = a.human_review_required ? '#991B1B' : '#92400E';

      const reviewReasonHeight = doc.heightOfString(a.human_review_reason, { width: pageWidth - 24 });
      const reviewBoxHeight = Math.max(46, reviewReasonHeight + 28);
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

      // Uploaded Photograph
      if (input.imageBuffer && input.imageBuffer.length > 0) {
        ensureSpace(doc, 220);
        doc.fillColor('#0F172A').font('Helvetica-Bold').fontSize(10.5).text('UPLOADED BATTERY PHOTOGRAPH', startX, doc.y);
        if (input.imageFilename) {
          doc
            .fillColor('#64748B')
            .font('Helvetica')
            .fontSize(8.2)
            .text(`File: ${input.imageFilename}`, startX, doc.y + 2, { width: pageWidth, align: 'right' });
        }
        doc.y += 16;

        const imgBoxHeight = 195;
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
              'Uploaded image format could not be rasterized natively inside PDF stream. Use PNG or JPEG export from the dashboard.',
              startX + 18,
              doc.y + 84,
              { width: pageWidth - 36, align: 'center' }
            );
        }
        doc.y += imgBoxHeight + 14;
      }

      // Section Helper
      const writeSectionHeading = (title: string) => {
        ensureSpace(doc, 40);
        doc.fillColor('#0F172A').font('Helvetica-Bold').fontSize(10.5).text(title, startX, doc.y);
        doc.moveTo(startX, doc.y + 14).lineTo(startX + pageWidth, doc.y + 14).stroke('#CBD5E1');
        doc.y += 20;
      };

      // Observations: Inspection Summary + Detected Components
      writeSectionHeading('OBSERVATIONS & SUMMARY');
      doc
        .fillColor('#1E293B')
        .font('Helvetica')
        .fontSize(9.5)
        .text(a.inspection_summary, startX, doc.y, { width: pageWidth });
      doc.y += 10;

      doc.fillColor('#334155').font('Helvetica-Bold').fontSize(9).text('Detected Components:', startX, doc.y);
      doc.y += 12;
      if (a.detected_components.length === 0) {
        doc
          .fillColor('#64748B')
          .font('Helvetica-Oblique')
          .fontSize(9)
          .text('No components explicitly listed by vision model.', startX, doc.y);
        doc.y += 14;
      } else {
        doc
          .fillColor('#1E293B')
          .font('Helvetica')
          .fontSize(9)
          .text(a.detected_components.join(', '), startX, doc.y, { width: pageWidth });
        doc.y += 12;
      }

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
