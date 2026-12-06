import { Controller, Get, Query, UseGuards } from "@nestjs/common";
import {
  ApiBearerAuth,
  ApiOperation,
  ApiProperty,
  ApiResponse,
  ApiTags,
} from "@nestjs/swagger";
import { InjectDataSource } from "@nestjs/typeorm";
import { Type } from "class-transformer";
import { IsInt, IsOptional, Max, Min } from "class-validator";
import { DataSource } from "typeorm";
import { JwtAuthGuard } from "../auth/jwt-auth.guard";
import { Roles } from "../auth/roles.decorator";
import { RolesGuard } from "../auth/roles.guard";
import { OutboxRelayService } from "./outbox-relay.service";

export class AuditoriaQueryDto {
  @ApiProperty({ required: false, default: 50, minimum: 1, maximum: 200 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(200)
  limit?: number;
}

interface FilaBitacora {
  bit_id: string;
  bit_accion: string;
  bit_entidad: string;
  bit_entidad_id: string | null;
  bit_detalle: Record<string, unknown>;
  bit_creado_en: Date;
}

// Lo que el consumidor del bus guardó en ms_audit.bitacora, del más reciente al más antiguo.
@ApiTags("Panel B2B")
@ApiBearerAuth()
@Controller({ path: "admin/auditoria", version: "2" })
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles("ADMIN")
export class AuditoriaController {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly relay: OutboxRelayService,
  ) {}

  @Get("eventos")
  @ApiOperation({
    summary:
      "Eventos consumidos desde el bus (RabbitMQ) por el servicio de auditoría",
  })
  @ApiResponse({
    status: 200,
    description: "Últimos eventos y estado del bus.",
  })
  async eventos(@Query() query: AuditoriaQueryDto) {
    const filas: FilaBitacora[] = await this.dataSource.query(
      `SELECT bit_id, bit_accion, bit_entidad, bit_entidad_id, bit_detalle, bit_creado_en
         FROM ms_audit.bitacora
        WHERE bit_accion LIKE 'evento.%'
        ORDER BY bit_id DESC
        LIMIT $1`,
      [query.limit ?? 50],
    );
    const data = filas.map((f) => ({
      event_id: f.bit_detalle.event_id,
      event_type: f.bit_detalle.event_type,
      entidad: f.bit_entidad,
      aggregate_id: f.bit_entidad_id,
      correlation_id: f.bit_detalle.correlation_id ?? null,
      ocurrido_en: f.bit_detalle.timestamp,
      consumido_en: f.bit_creado_en,
    }));
    return {
      bus: await this.relay.estado(),
      data,
      meta: { totalItems: data.length },
    };
  }
}
