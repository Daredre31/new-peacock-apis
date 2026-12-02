import PDFDocument from 'pdfkit';
import type { Conduct } from './reportCard.repository';

/** Everything printed on one card. The JSON card and the PDF are built from the same object, so they can never disagree. */
export interface ReportCardData {
  studentId: string; studentName: string; admissionNo: string; className: string; department: string | null; termName: string; sessionName: string;
  title: string;
  columns: { key: string; name: string; max: number }[];
  totalMax: number;
  rows: { subjectId: string; subject: string; components: (number | null)[]; caSubtotal: number | null; examScore: number | null; total: number | null; grade: string | null; remark: string | null }[];
  subjectsOffered: number; marksObtained: number; marksObtainable: number; percentage: number | null;
  /** Marks obtained over the subjects taken, two decimals, and the grade that average earns on the version's grade bands. */
  average: number | null; overallGrade: string | null; overallRemark: string | null;
  /** The assessment version the results were graded under. */
  assessmentVersion: number | null;
  classSize: number; position: number | null;
  attendance: {
    school: { opened: number | null; present: number | null; late: number | null; absent: number | null };
    activities: { held: number | null; present: number | null; late: number | null; absent: number | null };
  };
  conduct: Conduct | null;
  classTeacher: string | null;
  classTeacherComment: { text: string | null; date: string | null };
  principalComment: { text: string | null; name: string | null; date: string | null };
  nextTermBegins: string | null;
  /** Shown on the printout until the results are published. */
  provisional: boolean;
}

/** What every card of one printout shares: the school's letterhead and the pictures that go on it. */
export interface PdfBrand {
  name: string; motto: string | null; address: string | null; phone: string | null; email: string | null;
  logo: Buffer | null; signature: Buffer | null; stamp: Buffer | null;
  /** The date the card was printed, as YYYY-MM-DD. */
  issuedOn: string;
}

const L = 30;
const W = 535;
const PAGE_H = 842;
const FOOTER_H = 146;
const GRID = '#888888';

const num = (n: number | null): string => (n === null ? '-' : String(n));
const ordinal = (n: number): string => {
  const rest = n % 100;
  if (rest >= 11 && rest <= 13) return `${n}th`;
  return `${n}${({ 1: 'st', 2: 'nd', 3: 'rd' } as Record<number, string>)[n % 10] ?? 'th'}`;
};
export const formatDate = (iso: string | null): string =>
  iso ? new Date(`${iso.slice(0, 10)}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }) : '';

type Doc = InstanceType<typeof PDFDocument>;

function text(doc: Doc, value: string, x: number, y: number, o: { w: number; size?: number; bold?: boolean; italic?: boolean; align?: 'left' | 'center' | 'right'; color?: string }): void {
  doc.fillColor(o.color ?? 'black').font(o.bold ? 'Helvetica-Bold' : o.italic ? 'Helvetica-Oblique' : 'Helvetica').fontSize(o.size ?? 9)
    .text(value, x, y, { width: o.w, align: o.align ?? 'left', lineBreak: false });
  doc.fillColor('black');
}

function picture(doc: Doc, image: Buffer | null, x: number, y: number, w: number, h: number): void {
  if (!image) return;
  try {
    doc.image(image, x, y, { fit: [w, h], align: 'center', valign: 'center' });
  } catch {
    // A damaged picture must not stop the card from printing.
  }
}

/** A grid of cells. Each row is drawn with its own height, so the caller decides how much room it takes. */
function grid(doc: Doc, x: number, y: number, widths: number[], heights: number[]): void {
  const total = widths.reduce((s, w) => s + w, 0);
  const height = heights.reduce((s, h) => s + h, 0);
  doc.strokeColor(GRID).lineWidth(0.5).rect(x, y, total, height).stroke();
  let cy = y;
  for (const h of heights.slice(0, -1)) { cy += h; doc.moveTo(x, cy).lineTo(x + total, cy).stroke(); }
  let cx = x;
  for (const w of widths.slice(0, -1)) { cx += w; doc.moveTo(cx, y).lineTo(cx, y + height).stroke(); }
}

function drawLetterhead(doc: Doc, brand: PdfBrand): void {
  picture(doc, brand.logo, L, 30, 66, 66);
  text(doc, brand.name, L + 72, 32, { w: W - 144, size: 18, bold: true, align: 'center' });
  if (brand.motto) text(doc, brand.motto, L + 72, 55, { w: W - 144, size: 10, italic: true, align: 'center' });
  const contact = [brand.address, brand.phone, brand.email].filter(Boolean).join('  |  ');
  if (contact) text(doc, contact, L + 72, 71, { w: W - 144, size: 7.5, align: 'center', color: '#444444' });
}

function drawCard(doc: Doc, d: ReportCardData, brand: PdfBrand): void {
  drawLetterhead(doc, brand);
  text(doc, d.title, L, 100, { w: W, size: 12, bold: true, align: 'center' });
  const third = W / 3;
  text(doc, `Term: ${d.termName}`, L, 118, { w: third, size: 9.5 });
  text(doc, `Session: ${d.sessionName}`, L + third, 118, { w: third, size: 9.5, align: 'center' });
  text(doc, `Date: ${formatDate(brand.issuedOn)}`, L + 2 * third, 118, { w: third, size: 9.5, align: 'right' });
  if (d.provisional) text(doc, 'PROVISIONAL: THESE RESULTS ARE NOT YET PUBLISHED', L, 131, { w: W, size: 7.5, bold: true, align: 'center', color: '#B00020' });

  // Who the card is for
  const half = W / 2;
  const field = (label: string, value: string, x: number, y: number): void => {
    text(doc, `${label}:`, x, y, { w: 70, size: 9, bold: true });
    text(doc, value, x + 70, y, { w: half - 75, size: 9 });
  };
  field('Name', d.studentName, L, 144);
  field('Admission No', d.admissionNo, L + half, 144);
  field('Class', d.department ? `${d.className} (${d.department})` : d.className, L, 158);
  field('Class Teacher', d.classTeacher ?? '', L + half, 158);

  // Regularity and punctuality
  text(doc, 'REGULARITY AND PUNCTUALITY', L, 176, { w: W, size: 8.5, bold: true });
  const aw = [255, 140, 140];
  const ah = [15, 14, 14, 14];
  const ay = 188;
  grid(doc, L, ay, aw, ah);
  const { school, activities } = d.attendance;
  const attendanceRows: [string, string, string][] = [
    ['', 'School', 'Sports/Club and other activities'],
    ['Number of times school opened / activities held', num(school.opened), num(activities.held)],
    ['Number of times present', num(school.present), num(activities.present)],
    ['Number of times late / absent', `${num(school.late)} / ${num(school.absent)}`, `${num(activities.late)} / ${num(activities.absent)}`],
  ];
  attendanceRows.forEach((row, i) => {
    const rowY = ay + ah.slice(0, i).reduce((s, h) => s + h, 0) + 3.5;
    text(doc, row[0], L + 4, rowY, { w: (aw[0] ?? 0) - 8, size: 8 });
    text(doc, row[1], L + (aw[0] ?? 0), rowY, { w: aw[1] ?? 0, size: 8, align: 'center', bold: i === 0 });
    text(doc, row[2], L + (aw[0] ?? 0) + (aw[1] ?? 0), rowY, { w: aw[2] ?? 0, size: 8, align: 'center', bold: i === 0 });
  });

  // Academic performance: the whole subject list shares the room left above the footer
  const tableTop = 256;
  text(doc, 'ACADEMIC PERFORMANCE', L, tableTop, { w: W, size: 8.5, bold: true });
  const headY = tableTop + 12;
  const headH = 22;
  const footerTop = PAGE_H - 30 - FOOTER_H;
  const rowH = Math.max(9, Math.min(17, Math.floor((footerTop - 8 - (headY + headH)) / Math.max(1, d.rows.length))));
  const size = rowH >= 15 ? 9 : rowH >= 12 ? 8 : 7;

  const n = d.columns.length;
  const subjectW = 170;
  const totalW = 48;
  const compW = Math.min(48, Math.floor((W - subjectW - totalW - 110) / Math.max(1, n)));
  const remarkW = W - subjectW - totalW - compW * n;
  const widths = [subjectW, ...d.columns.map(() => compW), totalW, remarkW];
  const lastW = widths.length - 1;
  const at = (col: number): number => L + widths.slice(0, col).reduce((s, w) => s + w, 0);

  grid(doc, L, headY, widths, [headH, ...d.rows.map(() => rowH)]);
  doc.rect(L, headY, W, headH).fillColor('#EEEEEE').fill().fillColor('black');
  grid(doc, L, headY, widths, [headH]);
  text(doc, 'Subject', L + 4, headY + 7, { w: subjectW - 8, size: 9, bold: true });
  d.columns.forEach((c, i) => {
    text(doc, String(c.max), at(i + 1), headY + 3, { w: compW, size: 9, bold: true, align: 'center' });
    text(doc, c.key, at(i + 1), headY + 14, { w: compW, size: 6, align: 'center', color: '#555555' });
  });
  text(doc, String(d.totalMax), at(n + 1), headY + 3, { w: totalW, size: 9, bold: true, align: 'center' });
  text(doc, 'Total', at(n + 1), headY + 14, { w: totalW, size: 6, align: 'center', color: '#555555' });
  text(doc, 'Remark', at(lastW) + 4, headY + 7, { w: remarkW - 8, size: 9, bold: true });

  d.rows.forEach((row, r) => {
    const cy = headY + headH + r * rowH + Math.max(1, (rowH - size) / 2 - 1);
    text(doc, row.subject, L + 4, cy, { w: subjectW - 8, size });
    row.components.forEach((v, i) => text(doc, num(v), at(i + 1), cy, { w: compW, size, align: 'center' }));
    text(doc, num(row.total), at(n + 1), cy, { w: totalW, size, align: 'center', bold: true });
    text(doc, row.grade ? `${row.grade} - ${row.remark ?? ''}` : '', at(lastW) + 4, cy, { w: remarkW - 8, size });
  });

  // Footer
  const fw = W / 3;
  const total = (label: string, value: string, col: number, y: number): void => {
    text(doc, `${label}:`, L + col * fw, y, { w: 95, size: 9, bold: true });
    text(doc, value, L + col * fw + 95, y, { w: fw - 100, size: 9 });
  };
  total('Marks Obtained', String(d.marksObtained), 0, footerTop);
  total('Marks Obtainable', String(d.marksObtainable), 1, footerTop);
  total('Percentage', d.percentage === null ? '-' : `${d.percentage.toFixed(2)}%${d.overallGrade ? ` (${d.overallGrade})` : ''}`, 2, footerTop);
  total('No. on Roll', String(d.classSize), 0, footerTop + 15);
  total('Position', d.position === null ? '-' : ordinal(d.position), 1, footerTop + 15);
  total('Conduct', d.conduct ? d.conduct.replace(/_/g, ' ').toLowerCase() : '-', 2, footerTop + 15);

  const boxH = 46;
  const comment = (label: string, body: string | null, name: string | null, date: string | null, y: number, signature: Buffer | null, stamp: Buffer | null): void => {
    doc.strokeColor(GRID).lineWidth(0.5).rect(L, y, W, boxH).stroke();
    text(doc, label, L + 5, y + 4, { w: W - 10, size: 8, bold: true });
    doc.fillColor('black').font('Helvetica').fontSize(8.5).text(body ?? '', L + 5, y + 15, { width: W - 10 - (stamp ? 46 : 0), height: 18, ellipsis: true });
    picture(doc, signature, L + 52, y + boxH - 24, 70, 22);
    text(doc, 'Signature:', L + 5, y + boxH - 12, { w: 50, size: 8 });
    doc.moveTo(L + 52, y + boxH - 4).lineTo(L + 200, y + boxH - 4).strokeColor('black').lineWidth(0.4).stroke();
    if (name) text(doc, name, L + 205, y + boxH - 12, { w: 170, size: 8, color: '#333333' });
    text(doc, `Date: ${formatDate(date)}`, L + W - 150, y + boxH - 12, { w: 145, size: 8, align: 'right' });
    picture(doc, stamp, L + W - 46, y + 3, 42, 42);
  };
  const boxY = footerTop + 34;
  comment('Class Teacher\'s Comments:', d.classTeacherComment.text, d.classTeacher, d.classTeacherComment.date, boxY, null, null);
  comment('Principal\'s Comments:', d.principalComment.text, d.principalComment.name, d.principalComment.date, boxY + boxH + 6, brand.signature, brand.stamp);

  const when = d.nextTermBegins ? formatDate(d.nextTermBegins) : '______________________';
  text(doc, `Please return this card to the school on ${when} when next term begins.`, L, boxY + 2 * boxH + 14, { w: W, size: 8.5, italic: true });
}

export function renderReportCards(cards: ReportCardData[], brand: PdfBrand): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const first = cards[0];
    const title = cards.length === 1 && first ? `Report card: ${first.studentName}` : `Report cards: ${first?.className ?? ''}`;
    const doc = new PDFDocument({ size: 'A4', margin: L, info: { Title: title, Author: brand.name } });
    const chunks: Buffer[] = [];
    doc.on('data', (chunk: Buffer) => chunks.push(chunk));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    cards.forEach((card, i) => {
      if (i > 0) doc.addPage();
      drawCard(doc, card, brand);
    });
    doc.end();
  });
}
