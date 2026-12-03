/** Quantas linhas por página. O PostgREST corta em 1000 por padrão. */
const PAGE_SIZE = 1000;

/** Teto por ferramenta, para uma pergunta não varrer a base inteira. */
const MAX_ROWS = 20_000;

/** O mínimo que a consulta precisa expor — sem amarrar nos genéricos do postgrest-js. */
interface RangeQuery {
  range(
    from: number,
    to: number
  ): PromiseLike<{ data: unknown[] | null; error: { message: string } | null }>;
}

/**
 * Lê todas as linhas da consulta, de mil em mil.
 *
 * O `max-rows` do PostgREST trunca **calado**: uma consulta sem paginação
 * devolve as primeiras mil linhas como se fossem todas, e o total sai errado
 * sem nenhum erro. Então aqui a página é explícita, e quando bate no teto a
 * ferramenta devolve `truncado: true` para o agente dizer que o número é
 * parcial em vez de afirmar um total que não é o total.
 */
export async function fetchAllRows<T>(
  build: () => RangeQuery
): Promise<{ rows: T[]; truncado: boolean }> {
  const rows: T[] = [];

  for (let from = 0; from < MAX_ROWS; from += PAGE_SIZE) {
    const { data, error } = await build().range(from, from + PAGE_SIZE - 1);
    if (error) throw new Error(error.message);

    const page = (data ?? []) as T[];
    rows.push(...page);

    if (page.length < PAGE_SIZE) return { rows, truncado: false };
  }

  return { rows, truncado: true };
}
