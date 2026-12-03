import { calculateServiceUsageCost, type ProductItem, type ServiceProductUsage } from "@/lib/products/catalog";
import { loadSupabaseCatalog } from "@/lib/products/supabase-catalog";
import type { AgentToolContext } from "@/lib/agents/types";

export interface ServiceRow {
  id: string;
  name: string;
  price: number | string | null;
  duration_minutes: number | null;
  category: string | null;
  active: boolean;
}

export interface PricedService {
  id: string;
  nome: string;
  preco: number;
  custo: number;
  margem: number;
  margem_pct: number | null;
  precificado: boolean;
  categoria: string | null;
  duracao_min: number | null;
  ativo: boolean;
}

function round(value: number) {
  return Math.round(value * 100) / 100;
}

/**
 * Preço, custo e margem de cada serviço.
 *
 * O custo sai de `calculateServiceUsageCost`, a mesma função que o card do
 * serviço usa — líquido pelo tamanho da embalagem, utensílio e patrimônio
 * divididos por quantos serviços a unidade atende, linha avulsa pelo valor
 * digitado. Serviço sem precificação entra com custo zero e
 * `precificado: false`, para o agente dizer que não sabe em vez de alardear
 * margem de 100%.
 */
export function priceServices(input: {
  services: ServiceRow[];
  usagesByService: Record<string, ServiceProductUsage[]>;
  products: ProductItem[];
}): PricedService[] {
  return input.services.map((service) => {
    const usages = input.usagesByService[service.id] ?? [];
    const custo = round(
      usages.reduce(
        (sum, usage) => sum + calculateServiceUsageCost(usage, input.products),
        0
      )
    );
    const preco = round(Number(service.price ?? 0) || 0);
    const margem = round(preco - custo);

    return {
      id: service.id,
      nome: service.name,
      preco,
      custo,
      margem,
      margem_pct: preco > 0 ? round((margem / preco) * 100) : null,
      precificado: usages.length > 0,
      categoria: service.category,
      duracao_min: service.duration_minutes,
      ativo: service.active,
    };
  });
}

/** Carrega serviços e catálogo e devolve tudo já precificado. */
export async function loadPricedServices(ctx: AgentToolContext) {
  const [servicesResult, catalog] = await Promise.all([
    ctx.supabase
      .from("services")
      .select("id, name, price, duration_minutes, category, active")
      .eq("workshop_id", ctx.workshopId)
      .order("name", { ascending: true }),
    loadSupabaseCatalog(ctx.supabase, ctx.workshopId),
  ]);

  if (servicesResult.error) throw new Error(servicesResult.error.message);

  return {
    precificados: priceServices({
      services: (servicesResult.data ?? []) as unknown as ServiceRow[],
      usagesByService: catalog.serviceProductUsages,
      products: catalog.products,
    }),
    produtos: catalog.products,
  };
}
