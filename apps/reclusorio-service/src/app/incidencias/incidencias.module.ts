import { Body, Controller, Delete, Get, Injectable, Module, Param, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { InjectRepository } from '@nestjs/typeorm';
import {
  Between,
  FindOptionsWhere,
  ILike,
  In,
  LessThanOrEqual,
  MoreThanOrEqual,
  Repository,
} from 'typeorm';
import { IsBoolean, IsDateString, IsOptional, IsString, IsUUID, MaxLength } from 'class-validator';
import { DatabaseModule } from '@icms/database';
import { BusinessRuleException, EntityNotFoundException, PaginationQueryDto, paginate } from '@icms/common';
import { RequirePermissions } from '@icms/auth';
import { EstadoRevision, marcarRevision } from '../actividades/revision';
import {
  Incidencia,
  IncidenciaAutoridad,
  IncidenciaElemento,
  IncidenciaPersona,
} from '../entities/incidencia.entities';
import { Autoridad, Centro, TipoIncidencia } from '../entities/catalogos-administrables.entities';
import { PersonasModule, PersonasService } from '../personas/personas.module';
import { ElementosModule, ElementosService } from '../elementos/elementos.module';
import { ValidadorCatalogos } from '../actividades/validador-catalogos.service';
import { NotificadorDominio } from '../notificaciones/notificador-dominio';
import { AltaIdempotente } from '../comun/alta-idempotente';

class CrearIncidenciaDto {
  @IsUUID() idCentroPenitenciario!: string;
  @IsDateString() fecha!: string;
  @IsUUID() idTipoIncidencia!: string;
  @IsString() @MaxLength(2000) descripcion!: string;
  @IsOptional() @IsString() @MaxLength(100) iph?: string;
  /** RF-INC-007: nombre libre cuando el elemento no está registrado. */
  @IsOptional() @IsString() @MaxLength(255) primerRespondiente?: string;
  @IsOptional() @IsString() narrativa?: string;
}

class AsociarPersonaDto {
  @IsUUID() idPersona!: string;
}

/** Rango opcional para el resumen del mapa (P11). */
class ResumenIncidenciasQuery {
  @IsOptional() @IsDateString() desde?: string;
  @IsOptional() @IsDateString() hasta?: string;
}

/** Listado con filtros opcionales por centro, rango (mapa, P11) y persona. */
class FiltroIncidenciasQuery extends PaginationQueryDto {
  @IsOptional() @IsUUID() idCentroPenitenciario?: string;
  @IsOptional() @IsDateString() desde?: string;
  @IsOptional() @IsDateString() hasta?: string;
  /** Incidencias donde la persona está asociada (tab del expediente). */
  @IsOptional() @IsUUID() idPersona?: string;
  /** Búsqueda por descripción o IPH (homologación de listados). */
  @IsOptional() @IsString() buscar?: string;
}

class AsociarAutoridadDto {
  @IsUUID() idAutoridad!: string;
}

class AsociarElementoIncidenciaDto {
  @IsUUID() idElemento!: string;
  /** Marca al elemento registrado como primer respondiente (RF-INC-007). */
  @IsOptional() @IsBoolean() primerRespondiente?: boolean;
}

@Injectable()
export class IncidenciasService {
  constructor(
    @InjectRepository(Incidencia) private readonly repo: Repository<Incidencia>,
    @InjectRepository(IncidenciaPersona) private readonly rePersonas: Repository<IncidenciaPersona>,
    @InjectRepository(IncidenciaAutoridad) private readonly reAutoridades: Repository<IncidenciaAutoridad>,
    @InjectRepository(IncidenciaElemento) private readonly reElementos: Repository<IncidenciaElemento>,
    private readonly personas: PersonasService,
    private readonly elementos: ElementosService,
    private readonly catalogos: ValidadorCatalogos,
    private readonly notificador: NotificadorDominio,
  ) {}

  /** RF-INC-001/002: registro INDEPENDIENTE — puede persistir sin personas. */
  async crear(dto: CrearIncidenciaDto) {
    await this.catalogos.asegurarActivo(Centro, 'idCentro', dto.idCentroPenitenciario, 'Centro penitenciario');
    await this.catalogos.asegurarActivo(TipoIncidencia, 'idTipoIncidencia', dto.idTipoIncidencia, 'Tipo de incidencia');
    const incidencia = await this.repo.save(this.repo.create(dto));
    this.notificador.difundir(
      'Incidencia registrada',
      incidencia.descripcion?.slice(0, 180) ?? 'Se registró una incidencia.',
      `/incidencias/${incidencia.idIncidencia}`,
    );
    return incidencia;
  }

  /** RF-INC-009: consulta paginada (DP-010), con filtros del mapa (P11). */
  async listar(query: FiltroIncidenciasQuery) {
    const where: FindOptionsWhere<Incidencia> = {};
    if (query.idCentroPenitenciario) where.idCentroPenitenciario = query.idCentroPenitenciario;
    if (query.idPersona) {
      const vinculos = await this.rePersonas.find({ where: { idPersona: query.idPersona } });
      if (vinculos.length === 0) return paginate([], 0, query);
      where.idIncidencia = In(vinculos.map((v) => v.idIncidencia));
    }
    if (query.desde && query.hasta) {
      where.fecha = Between(new Date(query.desde), new Date(query.hasta));
    } else if (query.desde) {
      where.fecha = MoreThanOrEqual(new Date(query.desde));
    } else if (query.hasta) {
      where.fecha = LessThanOrEqual(new Date(query.hasta));
    }
    const filtros: FindOptionsWhere<Incidencia>[] = query.buscar
      ? [
          { ...where, descripcion: ILike(`%${query.buscar.trim()}%`) },
          { ...where, iph: ILike(`%${query.buscar.trim()}%`) },
        ]
      : [where];
    const [items, total] = await this.repo.findAndCount({
      where: filtros,
      skip: (query.page - 1) * query.limit,
      take: query.limit,
      order: { fecha: 'DESC' },
    });
    return paginate(items, total, query);
  }

  /**
   * Conteo de incidencias por centro para el mapa del módulo Penitenciarios
   * (P11). Los registros DESCARTADOS (P10) no cuentan.
   */
  async resumenPorCentro(query: ResumenIncidenciasQuery) {
    const qb = this.repo
      .createQueryBuilder('i')
      .select('i.idCentroPenitenciario', 'idCentroPenitenciario')
      .addSelect('COUNT(*)', 'total')
      .addSelect('MAX(i.fecha)', 'ultimaFecha')
      .where('i.estadoRevision <> :descartado', { descartado: 'DESCARTADO' })
      .groupBy('i.idCentroPenitenciario')
      .orderBy('total', 'DESC');
    if (query.desde) qb.andWhere('i.fecha >= :desde', { desde: query.desde });
    if (query.hasta) qb.andWhere('i.fecha <= :hasta', { hasta: query.hasta });
    const filas = await qb.getRawMany<{
      idCentroPenitenciario: string;
      total: string;
      ultimaFecha: Date;
    }>();
    return filas.map((f) => ({
      idCentroPenitenciario: f.idCentroPenitenciario,
      total: Number(f.total),
      ultimaFecha: f.ultimaFecha,
    }));
  }

  /** RF-INC-009: detalle con TODAS las asociaciones. */
  async detalle(idIncidencia: string) {
    const incidencia = await this.obtener(idIncidencia);
    const [personas, autoridades, elementos] = await Promise.all([
      this.rePersonas.find({ where: { idIncidencia } }),
      this.reAutoridades.find({ where: { idIncidencia } }),
      this.reElementos.find({ where: { idIncidencia } }),
    ]);
    return {
      ...incidencia,
      personas: personas.map((p) => p.idPersona),
      autoridades: autoridades.map((a) => a.idAutoridad),
      elementos: elementos.map((e) => ({ idElemento: e.idElemento, primerRespondiente: e.primerRespondiente })),
    };
  }

  async obtener(idIncidencia: string): Promise<Incidencia> {
    const incidencia = await this.repo.findOne({ where: { idIncidencia } });
    if (!incidencia) throw new EntityNotFoundException('Incidencia', idIncidencia);
    return incidencia;
  }

  /** RF-INC-003: cero, una o varias personas existentes, sin duplicados. */
  async asociarPersona(idIncidencia: string, idPersona: string) {
    await this.obtener(idIncidencia);
    await this.personas.obtener(idPersona);
    if (await this.rePersonas.findOne({ where: { idIncidencia, idPersona } })) {
      throw new BusinessRuleException('La persona ya está asociada a esta incidencia');
    }
    return this.rePersonas.save(this.rePersonas.create({ idIncidencia, idPersona }));
  }

  /** RF-INC-004: autoridades de apoyo del catálogo. */
  async asociarAutoridad(idIncidencia: string, idAutoridad: string) {
    await this.obtener(idIncidencia);
    await this.catalogos.asegurarActivo(Autoridad, 'idAutoridad', idAutoridad, 'Autoridad');
    if (await this.reAutoridades.findOne({ where: { idIncidencia, idAutoridad } })) {
      throw new BusinessRuleException('La autoridad ya está asociada a esta incidencia');
    }
    return this.reAutoridades.save(this.reAutoridades.create({ idIncidencia, idAutoridad }));
  }

  /** RF-INC-005 + RF-INC-007: elementos participantes; marca al primer respondiente. */
  async asociarElemento(idIncidencia: string, dto: AsociarElementoIncidenciaDto) {
    await this.obtener(idIncidencia);
    await this.elementos.obtener(dto.idElemento);
    if (await this.reElementos.findOne({ where: { idIncidencia, idElemento: dto.idElemento } })) {
      throw new BusinessRuleException('El elemento ya está asociado a esta incidencia');
    }
    return this.reElementos.save(
      this.reElementos.create({
        idIncidencia,
        idElemento: dto.idElemento,
        primerRespondiente: dto.primerRespondiente ?? false,
      }),
    );
  }

  /** Validación inicial P10: confirmar o descartar una única vez. */
  revisar(id: string, estado: EstadoRevision) {
    return marcarRevision(this.repo as never, 'idIncidencia', id, estado, 'Incidencia');
  }

  /** QA 03/09: las asociaciones solo se modifican mientras la incidencia sigue PENDIENTE. */
  private async asegurarPendiente(idIncidencia: string): Promise<void> {
    const incidencia = await this.obtener(idIncidencia);
    if (incidencia.estadoRevision !== 'PENDIENTE') {
      throw new BusinessRuleException(
        'Las asociaciones solo pueden modificarse mientras la incidencia está pendiente de revisión',
      );
    }
  }

  async desasociarPersona(idIncidencia: string, idPersona: string) {
    await this.asegurarPendiente(idIncidencia);
    const relacion = await this.rePersonas.findOne({ where: { idIncidencia, idPersona } });
    if (!relacion) throw new EntityNotFoundException('Persona asociada', idPersona);
    await this.rePersonas.remove(relacion);
    return { eliminado: true };
  }

  async desasociarAutoridad(idIncidencia: string, idAutoridad: string) {
    await this.asegurarPendiente(idIncidencia);
    const relacion = await this.reAutoridades.findOne({ where: { idIncidencia, idAutoridad } });
    if (!relacion) throw new EntityNotFoundException('Autoridad asociada', idAutoridad);
    await this.reAutoridades.remove(relacion);
    return { eliminado: true };
  }

  async desasociarElemento(idIncidencia: string, idElemento: string) {
    await this.asegurarPendiente(idIncidencia);
    const relacion = await this.reElementos.findOne({ where: { idIncidencia, idElemento } });
    if (!relacion) throw new EntityNotFoundException('Elemento asociado', idElemento);
    await this.reElementos.remove(relacion);
    return { eliminado: true };
  }
}

@ApiTags('incidencias')
@ApiBearerAuth()
@Controller('incidencias')
export class IncidenciasController {
  constructor(private readonly service: IncidenciasService) {}

  @Get()
  @RequirePermissions('incidencias:consultar')
  @ApiOperation({ summary: 'Consultar incidencias (paginado; filtros del mapa)' })
  listar(@Query() query: FiltroIncidenciasQuery) {
    return this.service.listar(query);
  }

  @Get('resumen-por-centro')
  @RequirePermissions('incidencias:consultar')
  @ApiOperation({
    summary: 'Conteo de incidencias por centro, con rango de fechas opcional (mapa)',
  })
  resumenPorCentro(@Query() query: ResumenIncidenciasQuery) {
    return this.service.resumenPorCentro(query);
  }

  @Get(':id')
  @RequirePermissions('incidencias:consultar')
  @ApiOperation({ summary: 'Detalle con personas, autoridades, elementos y archivos asociados' })
  detalle(@Param('id') id: string) {
    return this.service.detalle(id);
  }

  @Post()
  @AltaIdempotente()
  @RequirePermissions('incidencias:crear')
  @ApiOperation({ summary: 'Registrar incidencia independiente — sin personas es válido' })
  crear(@Body() dto: CrearIncidenciaDto) {
    return this.service.crear(dto);
  }

  @Post(':id/personas')
  @AltaIdempotente()
  @RequirePermissions('incidencias:asociar')
  @ApiOperation({ summary: 'Asociar persona existente' })
  asociarPersona(@Param('id') id: string, @Body() dto: AsociarPersonaDto) {
    return this.service.asociarPersona(id, dto.idPersona);
  }

  @Post(':id/autoridades')
  @AltaIdempotente()
  @RequirePermissions('incidencias:asociar')
  @ApiOperation({ summary: 'Asociar autoridad de apoyo' })
  asociarAutoridad(@Param('id') id: string, @Body() dto: AsociarAutoridadDto) {
    return this.service.asociarAutoridad(id, dto.idAutoridad);
  }

  @Post(':id/elementos')
  @AltaIdempotente()
  @RequirePermissions('incidencias:asociar')
  @ApiOperation({ summary: 'Asociar elemento; puede marcarse como primer respondiente' })
  asociarElemento(@Param('id') id: string, @Body() dto: AsociarElementoIncidenciaDto) {
    return this.service.asociarElemento(id, dto);
  }

  @Delete(':id/personas/:idPersona')
  @RequirePermissions('incidencias:asociar')
  @ApiOperation({ summary: 'Quitar persona asociada mientras la incidencia está pendiente (QA 03/09)' })
  desasociarPersona(@Param('id') id: string, @Param('idPersona') idPersona: string) {
    return this.service.desasociarPersona(id, idPersona);
  }

  @Delete(':id/autoridades/:idAutoridad')
  @RequirePermissions('incidencias:asociar')
  @ApiOperation({ summary: 'Quitar autoridad de apoyo mientras la incidencia está pendiente (QA 03/09)' })
  desasociarAutoridad(@Param('id') id: string, @Param('idAutoridad') idAutoridad: string) {
    return this.service.desasociarAutoridad(id, idAutoridad);
  }

  @Delete(':id/elementos/:idElemento')
  @RequirePermissions('incidencias:asociar')
  @ApiOperation({ summary: 'Quitar elemento participante mientras la incidencia está pendiente (QA 03/09)' })
  desasociarElemento(@Param('id') id: string, @Param('idElemento') idElemento: string) {
    return this.service.desasociarElemento(id, idElemento);
  }

  @Post(':id/confirmar')
  @RequirePermissions('incidencias:crear')
  @ApiOperation({ summary: 'Confirmar el registro (validación inicial, una sola vez)' })
  confirmar(@Param('id') id: string) {
    return this.service.revisar(id, 'CONFIRMADO');
  }

  @Post(':id/descartar')
  @RequirePermissions('incidencias:crear')
  @ApiOperation({ summary: 'Descartar el registro (validación inicial, una sola vez)' })
  descartar(@Param('id') id: string) {
    return this.service.revisar(id, 'DESCARTADO');
  }
}

@Module({
  imports: [
    DatabaseModule.forFeature([Incidencia, IncidenciaPersona, IncidenciaAutoridad, IncidenciaElemento]),
    PersonasModule,
    ElementosModule,
  ],
  controllers: [IncidenciasController],
  providers: [IncidenciasService, ValidadorCatalogos],
})
export class IncidenciasModule {}
