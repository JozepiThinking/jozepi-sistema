const DATE_KEY = /^\d{4}-\d{2}-\d{2}$/;

/** Valida AAAA-MM-DD de verdade: 2026-02-31 não passa. */
export function parseDateKey(value: unknown): string | null {
  if (typeof value !== "string" || !DATE_KEY.test(value)) return null;
  const [year, month, day] = value.split("-").map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  ) {
    return null;
  }
  return value;
}

export type PeriodInput = { inicio: string; fim: string };

/**
 * Lê o período que o modelo mandou. Devolve mensagem em português no lugar de
 * jogar exceção: o modelo lê o erro e chama de novo com a data certa.
 */
export function readPeriod(input: Record<string, unknown>): PeriodInput | { erro: string } {
  const inicio = parseDateKey(input.inicio);
  const fim = parseDateKey(input.fim);

  if (!inicio || !fim) {
    return {
      erro: "Datas inválidas. Use inicio e fim no formato AAAA-MM-DD (ex.: 2026-12-01).",
    };
  }
  if (inicio > fim) {
    return { erro: `Período invertido: inicio (${inicio}) é depois de fim (${fim}).` };
  }
  return { inicio, fim };
}

export function readPositiveInt(
  value: unknown,
  fallback: number,
  max: number
): number {
  const parsed = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(Math.max(Math.trunc(parsed), 1), max);
}

/** Dias entre duas datas-chave, contando as duas pontas. */
export function daysInPeriod(inicio: string, fim: string) {
  const start = Date.parse(`${inicio}T00:00:00Z`);
  const end = Date.parse(`${fim}T00:00:00Z`);
  return Math.round((end - start) / 86_400_000) + 1;
}

export const DATE_PROPERTY = {
  type: "string" as const,
  description: "Data no formato AAAA-MM-DD.",
};
