import { Controller, Get } from "@nestjs/common";
import { ApiOperation, ApiResponse, ApiTags } from "@nestjs/swagger";
import { CatalogService } from "../catalog/catalog.service";
import { LocationService } from "../location/location.service";

// Aeropuertos donde Ecuatravel opera (ms_location) con cuántas atracciones tiene cada uno
// (ms_catalog). El orden pone primero los de más atracciones.
@ApiTags("Catálogo")
@Controller({ path: "aeropuertos", version: "2" })
export class AeropuertosController {
  constructor(
    private readonly location: LocationService,
    private readonly catalog: CatalogService,
  ) {}

  @Get()
  @ApiOperation({
    summary: "Aeropuertos habilitados, ordenados por número de atracciones",
  })
  @ApiResponse({ status: 200, description: "Lista de aeropuertos." })
  async listar() {
    const [aeropuertos, conteo] = await Promise.all([
      this.location.aeropuertosActivos(),
      this.catalog.contarPorAeropuerto(),
    ]);
    const data = aeropuertos
      .map((a) => ({
        codigo: a.aer_codigo.trim(),
        nombre: a.aer_nombre,
        ciudad: a.ciudad?.ciu_nombre ?? null,
        provincia: a.ciudad?.provincia?.prov_nombre ?? null,
        atracciones: conteo.get(a.aer_codigo.trim()) ?? 0,
      }))
      .sort(
        (x, y) =>
          y.atracciones - x.atracciones || x.codigo.localeCompare(y.codigo),
      );
    return { data, meta: { totalItems: data.length } };
  }
}
