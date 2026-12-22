import { Body, Controller, Get, Injectable, Logger, Module, Put } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { InjectDataSource, InjectRepository } from '@nestjs/typeorm';
import { Cron, CronExpression, ScheduleModule } from '@nestjs/schedule';
import { DataSource, Repository } from 'typeorm';
import {
  ArrayMaxSize,
  ArrayMinSize,
  ArrayUnique,
  IsArray,
  IsBoolean,
  IsInt,
  Max,
  Min,
} from 'class-validator';
import { DatabaseModule } from '@icms/database';
import { RequirePermissions } from '@icms/auth';
import { AlertaAudiencia, Configuracion } from '../entities/configuracion.entities';
import { NotificadorDominio } from '../notificaciones/notificador-dominio';
import { fechaLegible } from '../comun/zona-horaria';

export const CLAVE_ALERTA_AUDIENCIA = 'alerta_audiencia';

export interface ConfigAlertaAudiencia {
  activa: boolean;
  /** Minutos antes de la audiencia en que se avisa, de mayor a menor. */
  anticipacionesMinutos: number[];
}

/** Mientras nadie la ajuste: activa y un día antes. */
export const CONFIG_ALERTA_POR_DEFECTO: ConfigAlertaAudiencia = {
  activa: true,
  anticipacionesMinutos: [1440],
};

class ConfigAlertaAudienciaDto {
  @IsBoolean() activa!: boolean;

  /** De 1 a 3 avisos; cada uno entre 5 minutos y 30 días antes. */
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(3)
  @ArrayUnique()
  @IsInt({ each: true })
  @Min(5, { each: true })
  @Max(43200, { each: true })
  anticipacionesMinutos!: number[];
}

/** Audiencia por venir: una por persona + fecha y hora. */
interface Objetivo {
  idAudiencia: string;
  idPersona: string;
  fechaAudiencia: Date;
  persona: string;
  juzgado: string | null;
  tipo: string | null;
  modalidad: string | null;
}

/**
 * Audiencias que caen dentro de la ventana ($1, $1 + $2 minutos]:
 * - las registradas con fecha futura (audiencia agendada);
 * - la "fecha de la siguiente audiencia" del registro MÁS RECIENTE de cada
 *   persona (si después se registró otra audiencia, esa manda: una fecha
 *   siguiente vieja ya no avisa).
 * Si ambas apuntan al mismo evento (misma persona y hora) se avisa una vez,
 * con los datos del registro agendado. Los DESCARTADOS (P10) no cuentan.
 */
const SQL_OBJETIVOS = `
  WITH objetivos AS (
    SELECT a."idAudiencia", a."idPersona", a.fecha AS "fechaAudiencia",
           a."idJuzgado", a."idTipoAudiencia", a."idModalidadAudiencia", 0 AS prioridad
    FROM audiencias a
    WHERE a."estadoRevision" <> 'DESCARTADO'
      AND a.fecha > $1::timestamptz
      AND a.fecha <= $1::timestamptz + make_interval(mins => $2::int)
    UNION ALL
    SELECT u."idAudiencia", u."idPersona", u."fechaSiguienteAudiencia",
           u."idJuzgado", NULL::uuid, NULL::uuid, 1
    FROM (
      SELECT DISTINCT ON (a."idPersona") a.*
      FROM audiencias a
      WHERE a."estadoRevision" <> 'DESCARTADO'
      ORDER BY a."idPersona", a.fecha DESC
    ) u
    WHERE u."fechaSiguienteAudiencia" > $1::timestamptz
      AND u."fechaSiguienteAudiencia" <= $1::timestamptz + make_interval(mins => $2::int)
  )
  SELECT DISTINCT ON (o."idPersona", o."fechaAudiencia")
         o."idAudiencia", o."idPersona", o."fechaAudiencia",
         TRIM(CONCAT_WS(' ', p."primerNombre", p."apellidoPaterno", p."apellidoMaterno")) AS persona,
         j.nombre AS juzgado, t.nombre AS tipo, m.nombre AS modalidad
  FROM objetivos o
  JOIN personas p ON p."idPersona" = o."idPersona"
  LEFT JOIN juzgados j ON j."idJuzgado" = o."idJuzgado"
  LEFT JOIN tipo_audiencia t ON t."idTipoAudiencia" = o."idTipoAudiencia"
  LEFT JOIN modalidad_audiencia m ON m."idModalidadAudiencia" = o."idModalidadAudiencia"
  ORDER BY o."idPersona", o."fechaAudiencia", o.prioridad`;

/** "en 45 min", "en 1 h 30 min", "en 2 horas", "en 1 día", "en 3 días". */
export function cuantoFalta(minutos: number): string {
  const m = Math.max(1, Math.round(minutos));
  if (m < 60) return `en ${m} min`;
  if (m >= 23 * 60) {
    const dias = Math.round(m / 1440);
    return `en ${dias} ${dias === 1 ? 'día' : 'días'}`;
  }
  const h = Math.floor(m / 60);
  const resto = m % 60;
  if (resto === 0) return `en ${h} ${h === 1 ? 'hora' : 'horas'}`;
  return `en ${h} h ${resto} min`;
}

function mensaje(o: Objetivo, faltan: number): string {
  const detalle = [o.tipo, o.modalidad].filter(Boolean).join(', ');
  return (
    `${o.persona} tiene audiencia ${cuantoFalta(faltan)}: ${fechaLegible(new Date(o.fechaAudiencia))}` +
    (o.juzgado ? `, ${o.juzgado}` : '') +
    (detalle ? ` (${detalle})` : '') +
    '.'
  );
}

/**
 * P16 — Recordatorio de audiencias: cada minuto busca las audiencias por venir
 * y difunde "Audiencia próxima" a la campana de todos los usuarios con la
 * anticipación que fije un administrador (1 a 3 avisos, p. ej. 1 día y 2
 * horas antes). Cada aviso se "reclama" en `alertas_audiencia` con
 * INSERT ... ON CONFLICT, así nunca sale dos veces (ni con dos réplicas).
 */
@Injectable()
export class AlertasAudienciaService {
  private readonly logger = new Logger(AlertasAudienciaService.name);
  private revisando = false;

  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @InjectRepository(Configuracion) private readonly configuracion: Repository<Configuracion>,
    private readonly notificador: NotificadorDominio,
  ) {}

  async leer(): Promise<ConfigAlertaAudiencia> {
    const fila = await this.configuracion.findOne({ where: { clave: CLAVE_ALERTA_AUDIENCIA } });
    const valor = (fila?.valor ?? {}) as Partial<ConfigAlertaAudiencia>;
    return {
      activa: valor.activa ?? CONFIG_ALERTA_POR_DEFECTO.activa,
      anticipacionesMinutos: valor.anticipacionesMinutos?.length
        ? valor.anticipacionesMinutos
        : CONFIG_ALERTA_POR_DEFECTO.anticipacionesMinutos,
    };
  }

  async guardar(dto: ConfigAlertaAudienciaDto): Promise<ConfigAlertaAudiencia> {
    const valor: ConfigAlertaAudiencia = {
      activa: dto.activa,
      anticipacionesMinutos: [...new Set(dto.anticipacionesMinutos)].sort((a, b) => b - a),
    };
    const fila =
      (await this.configuracion.findOne({ where: { clave: CLAVE_ALERTA_AUDIENCIA } })) ??
      this.configuracion.create({ clave: CLAVE_ALERTA_AUDIENCIA });
    fila.valor = valor;
    await this.configuracion.save(fila);
    return valor;
  }

  @Cron(CronExpression.EVERY_MINUTE, { name: 'recordatorios-audiencia' })
  async revisar(): Promise<void> {
    if (this.revisando) return; // una vuelta lenta no se encima con la siguiente
    this.revisando = true;
    try {
      const enviados = await this.enviarRecordatorios(new Date());
      if (enviados > 0) this.logger.log(`Recordatorios de audiencia enviados: ${enviados}`);
    } catch (err) {
      this.logger.error(`Recordatorios de audiencia: ${(err as Error).message}`);
    } finally {
      this.revisando = false;
    }
  }

  /** Envía los recordatorios que ya tocan en `ahora`; devuelve cuántos salieron. */
  async enviarRecordatorios(ahora: Date): Promise<number> {
    const config = await this.leer();
    if (!config.activa) return 0;
    const ventana = Math.max(...config.anticipacionesMinutos);
    const objetivos: Objetivo[] = await this.dataSource.query(SQL_OBJETIVOS, [ahora, ventana]);

    let enviados = 0;
    for (const o of objetivos) {
      const faltan = (new Date(o.fechaAudiencia).getTime() - ahora.getTime()) / 60_000;
      // Avisos cuya hora ya llegó. Se reclaman TODOS de una vez: si la
      // audiencia se registró tarde (p. ej. 30 min antes con avisos de 1 día
      // y 1 hora), sale UN solo aviso y los demás quedan como vencidos.
      const aplicables = config.anticipacionesMinutos.filter((a) => a >= faltan);
      if (aplicables.length === 0) continue;
      const filas = aplicables.map((_, i) => `($1, $2, $3, $${i + 4})`).join(', ');
      const nuevos: unknown[] = await this.dataSource.query(
        `INSERT INTO alertas_audiencia ("idPersona", "fechaAudiencia", "idAudiencia", "anticipacionMinutos")
         VALUES ${filas} ON CONFLICT DO NOTHING RETURNING "anticipacionMinutos"`,
        [o.idPersona, o.fechaAudiencia, o.idAudiencia, ...aplicables],
      );
      if (nuevos.length === 0) continue;
      this.notificador.difundir(
        'Audiencia próxima',
        mensaje(o, faltan),
        `/personas/${o.idPersona}?pestana=audiencias`,
      );
      enviados++;
    }
    return enviados;
  }
}

@ApiTags('audiencias')
@ApiBearerAuth()
@Controller('audiencias/alertas')
export class AlertasAudienciaController {
  constructor(private readonly service: AlertasAudienciaService) {}

  @Get('configuracion')
  @RequirePermissions('catalogos:administrar')
  @ApiOperation({ summary: 'Configuración del recordatorio de audiencias (P16)' })
  leer() {
    return this.service.leer();
  }

  @Put('configuracion')
  @RequirePermissions('catalogos:administrar')
  @ApiOperation({ summary: 'Ajustar el recordatorio: activo y anticipaciones en minutos (P16)' })
  guardar(@Body() dto: ConfigAlertaAudienciaDto) {
    return this.service.guardar(dto);
  }
}

@Module({
  imports: [ScheduleModule.forRoot(), DatabaseModule.forFeature([Configuracion, AlertaAudiencia])],
  controllers: [AlertasAudienciaController],
  providers: [AlertasAudienciaService],
})
export class AlertasAudienciaModule {}
