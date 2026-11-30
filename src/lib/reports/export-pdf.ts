import { jsPDF } from "jspdf";
import autoTable from "jspdf-autotable";
import { formatSequentialNumber } from "@/lib/reports/sequential-number";
import type { ReportsReceiptPayload } from "@/lib/reports/export-data";
import {
  PDF_PAGE_MARGIN,
  PDF_PRIMARY,
  PDF_SUCCESS,
  PDF_MUTED,
  drawPdfCompanyHeader,
  drawPdfPageFooters,
  ensurePdfSpace,
  getPdfAutoTableFinalY,
  loadPdfLogoImage,
  pdfFileSlug,
  pdfMoney,
} from "@/lib/pdf/brand";

/**
 * `"download"` baixa o arquivo; `"open"` abre numa aba para ler antes de
 * salvar — é o que a linha da tabela faz, porque na maioria das vezes se quer
 * conferir o comprovante, não arquivá-lo.
 */
export type ReceiptPdfMode = "download" | "open";

export async function exportReceiptToPdf(
  payload: ReportsReceiptPayload,
  mode: ReceiptPdfMode = "download"
) {
  const doc = new jsPDF({ unit: "mm", format: "a4" });
  const logo = payload.meta.workshop.logoUrl
    ? await loadPdfLogoImage(payload.meta.workshop.logoUrl)
    : null;
  let y = drawPdfCompanyHeader(doc, {
    workshop: payload.meta.workshop,
    logo,
    documentTitle: "Comprovante de Prestação de Serviço",
    rightLines: [
      `Período: ${payload.meta.periodLabel}`,
      `Referente a: ${payload.meta.clientLabel}`,
    ],
  });

  if (payload.groups.length === 0) {
    doc.setFont("helvetica", "normal");
    doc.setFontSize(10);
    doc.setTextColor(...PDF_MUTED);
    doc.text("Nenhum lançamento selecionado para este comprovante.", PDF_PAGE_MARGIN, y + 6);
  }

  payload.groups.forEach((group) => {
    y = ensurePdfSpace(doc, y, 40);

    doc.setFont("helvetica", "bold");
    doc.setFontSize(11);
    doc.setTextColor(...PDF_PRIMARY);
    doc.text(group.clientName, PDF_PAGE_MARGIN, y);
    y += 5;

    const contactParts = [
      group.clientDocument ? `Documento: ${group.clientDocument}` : null,
      group.clientPhone ?? null,
      group.clientAddress ?? null,
    ].filter(Boolean);

    if (contactParts.length > 0) {
      doc.setFont("helvetica", "normal");
      doc.setFontSize(8.5);
      doc.setTextColor(...PDF_MUTED);
      const contactLines = doc.splitTextToSize(
        contactParts.join(" · "),
        doc.internal.pageSize.getWidth() - PDF_PAGE_MARGIN * 2
      );
      doc.text(contactLines, PDF_PAGE_MARGIN, y);
      y += contactLines.length * 4 + 2;
    }

    y += 2;
    autoTable(doc, {
      startY: y,
      margin: { left: PDF_PAGE_MARGIN, right: PDF_PAGE_MARGIN },
      head: [["Nº", "Data", "Serviço", "Valor"]],
      // Cada serviço da OS ocupa a sua linha, com o que foi cobrado por ele —
      // o mesmo formato do orçamento. Número e data só na primeira, senão a
      // repetição rouba a leitura de qual OS é qual.
      body: group.rows.flatMap((row) => {
        const numero = formatSequentialNumber(row.type, row.sequentialNumber);
        if (row.items.length === 0) {
          return [[numero, row.date, row.description, pdfMoney(row.amount)]];
        }
        return row.items.map((item, index) => [
          index === 0 ? numero : "",
          index === 0 ? row.date : "",
          item.quantity > 1 ? `${item.name} (${item.quantity}x)` : item.name,
          pdfMoney(item.subtotal),
        ]);
      }),
      headStyles: { fillColor: PDF_PRIMARY, textColor: 255 },
      styles: { fontSize: 8.5 },
      columnStyles: {
        0: { cellWidth: 22 },
        3: { halign: "right" },
      },
    });
    y = getPdfAutoTableFinalY(doc) + 6;

    doc.setFont("helvetica", "bold");
    doc.setFontSize(9.5);
    doc.setTextColor(...PDF_SUCCESS);
    doc.text(
      `Subtotal: ${pdfMoney(group.subtotal)}`,
      doc.internal.pageSize.getWidth() - PDF_PAGE_MARGIN,
      y,
      { align: "right" }
    );
    y += 10;
  });

  y = ensurePdfSpace(doc, y, 20);
  const pageWidth = doc.internal.pageSize.getWidth();
  doc.setFillColor(...PDF_PRIMARY);
  doc.roundedRect(PDF_PAGE_MARGIN, y, pageWidth - PDF_PAGE_MARGIN * 2, 14, 2, 2, "F");
  doc.setFont("helvetica", "bold");
  doc.setFontSize(11);
  doc.setTextColor(255, 255, 255);
  doc.text("TOTAL GERAL", PDF_PAGE_MARGIN + 5, y + 9);
  doc.text(pdfMoney(payload.grandTotal), pageWidth - PDF_PAGE_MARGIN - 5, y + 9, {
    align: "right",
  });

  drawPdfPageFooters(
    doc,
    `Comprovante emitido em ${payload.meta.generatedAtLabel} · ${payload.meta.workshop.name}`
  );

  const nome = `comprovante-${pdfFileSlug(payload.meta.clientLabel)}.pdf`;

  if (mode === "open") {
    // Blob em aba nova: o visualizador do navegador já traz imprimir e salvar.
    const url = doc.output("bloburl") as unknown as string;
    const aba = window.open(url, "_blank");
    // Bloqueador de pop-up: sem aba, baixa, que é melhor do que nada acontecer.
    if (!aba) doc.save(nome);
    return;
  }

  doc.save(nome);
}
