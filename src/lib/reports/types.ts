export interface ReportClient {
  id: string;
  name: string;
  phone: string | null;
  document: string | null;
  address: string | null;
}

export interface WorkshopInfo {
  name: string;
  document: string | null;
  phone: string | null;
  address: string | null;
  logoUrl: string | null;
  timezone: string;
}

export type RevenueKind = "automatic" | "manual";

/** Um serviço da OS, com o que foi cobrado por ele. */
export interface ReportServiceItem {
  name: string;
  quantity: number;
  unitPrice: number;
  subtotal: number;
}

export interface ReportRevenueEntry {
  id: string;
  date: string;
  clientId: string | null;
  clientName: string;
  /** Os nomes juntos, para a coluna da tela e a planilha. */
  serviceName: string;
  /** Um por serviço da OS: é o que o comprovante abre em linhas. */
  items: ReportServiceItem[];
  category: string;
  kind: RevenueKind;
  amount: number;
  sequentialNumber: number | null;
}

export interface ReportExpenseEntry {
  id: string;
  date: string;
  description: string;
  supplierName: string;
  category: string;
  amount: number;
  sequentialNumber: number | null;
}

export interface ReportsSourceData {
  workshop: WorkshopInfo;
  clients: ReportClient[];
  revenueEntries: ReportRevenueEntry[];
  expenseEntries: ReportExpenseEntry[];
}

export type ReportTransactionType = "receita" | "despesa";

export interface ReportTransactionRow {
  id: string;
  type: ReportTransactionType;
  date: string;
  clientId: string | null;
  clientName: string;
  description: string;
  category: string;
  amount: number;
  sequentialNumber: number | null;
  /** Vazio na despesa e na receita avulsa: elas não têm serviços por baixo. */
  items: ReportServiceItem[];
}
