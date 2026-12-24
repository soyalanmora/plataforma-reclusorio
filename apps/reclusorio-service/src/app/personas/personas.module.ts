import {
  Body,
  Controller,
  Get,
  Injectable,
  Module,
  Param,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import { ApiBearerAuth, ApiHeader, ApiOperation, ApiTags } from '@nestjs/swagger';
import { InjectRepository } from '@nestjs/typeorm';
import { Brackets, Repository } from 'typeorm';
import {
  IsDateString,
  IsNumber,
  IsOptional,
  IsString,
  Length,
  Matches,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { DatabaseModule } from '@icms/database';
import {
  BusinessRuleException,
  EntityNotFoundException,
  PaginationQueryDto,
  paginate,
} from '@icms/common';
import { RequirePermissions } from '@icms/auth';
import { Idempotent } from '@icms/redis';
import { Domicilio, Persona } from '../entities/persona.entities';
import { NotificadorDominio } from '../notificaciones/notificador-dominio';
import { AltaIdempotente, RETENCION_IDEMPOTENCIA_S } from '../comun/alta-idempotente';

/**
 * DTO de alta (RF-PER-003). Obligatoriedad según DP-007: primerNombre, curp
 * y fechaNacimiento son obligatorios EN LA VALIDACIÓN (el esquema los deja
 * opcionales por fidelidad al modelo — pendiente P1 del plan).
 */
class CrearPersonaDto {
  @IsString() @MaxLength(150) primerNombre!: string;
  @IsOptional() @IsString() @MaxLength(150) apellidoPaterno?: string;
  @IsOptional() @IsString() @MaxLength(150) apellidoMaterno?: string;
  @IsDateString() fechaNacimiento!: string;
  @IsOptional() @IsString() @MaxLength(150) alias?: string;
  @IsString()
  @Length(18, 18)
  @Matches(/^[A-Z][AEIOUX][A-Z]{2}\d{6}[HM][A-Z]{5}[0-9A-Z]\d$/i, {
    message: 'curp no tiene el formato oficial de 18 caracteres',
  })
  curp!: string;
  @IsOptional() @IsString() @MaxLength(50) genero?: string;
  @IsOptional() @IsString() @MaxLength(50) estadoCivil?: string;
  @IsOptional() @IsString() @MaxLength(50) nivelEducativo?: string;
  @IsOptional() @IsString() @MaxLength(50) ocupacion?: string;
  @IsOptional() @IsString() @MaxLength(255) nacionalidad?: string;
  @IsOptional() @IsString() @MaxLength(255) estadoNacimiento?: string;
  @IsOptional()
  @IsString()
  @MaxLength(10)
  @Matches(/^\d*$/, { message: 'numeroTelefono debe contener solo dígitos, sin espacios ni letras' })
  numeroTelefono?: string;
}

/** Modificación (RF-PER-005): todos los campos opcionales, mismos tipos/longitudes. */
class ModificarPersonaDto {
  @IsOptional() @IsString() @MaxLength(150) primerNombre?: string;
  @IsOptional() @IsString() @MaxLength(150) apellidoPaterno?: string;
  @IsOptional() @IsString() @MaxLength(150) apellidoMaterno?: string;
  @IsOptional() @IsDateString() fechaNacimiento?: string;
  @IsOptional() @IsString() @MaxLength(150) alias?: string;
  @IsOptional()
  @IsString()
  @Length(18, 18)
  @Matches(/^[A-Z][AEIOUX][A-Z]{2}\d{6}[HM][A-Z]{5}[0-9A-Z]\d$/i, {
    message: 'curp no tiene el formato oficial de 18 caracteres',
  })
  curp?: string;
  @IsOptional() @IsString() @MaxLength(50) genero?: string;
  @IsOptional() @IsString() @MaxLength(50) estadoCivil?: string;
  @IsOptional() @IsString() @MaxLength(50) nivelEducativo?: string;
  @IsOptional() @IsString() @MaxLength(50) ocupacion?: string;
  @IsOptional() @IsString() @MaxLength(255) nacionalidad?: string;
  @IsOptional() @IsString() @MaxLength(255) estadoNacimiento?: string;
  @IsOptional()
  @IsString()
  @MaxLength(10)
  @Matches(/^\d*$/, { message: 'numeroTelefono debe contener solo dígitos, sin espacios ni letras' })
  numeroTelefono?: string;
}

/** Búsqueda (RF-PER-002): como mínimo por nombre, apellidos, alias y CURP. */
class BuscarPersonasQuery extends PaginationQueryDto {
  /** Texto libre que se compara contra nombre, apellidos y alias. */
  @IsOptional() @IsString() @MaxLength(150) buscar?: string;
  /** Coincidencia exacta (insensible a mayúsculas) de CURP. */
  @IsOptional() @IsString() @MaxLength(18) curp?: string;
}

class CrearDomicilioDto {
  @IsString() @MaxLength(150) calle!: string;
  @IsOptional() @IsString() @MaxLength(30) numeroExterior?: string;
  @IsOptional() @IsString() @MaxLength(30) numeroInterior?: string;
  @IsOptional() @IsString() @MaxLength(150) cruce1?: string;
  @IsOptional() @IsString() @MaxLength(150) cruce2?: string;
  @IsOptional() @IsString() @MaxLength(150) colonia?: string;
  @IsOptional() @IsString() @MaxLength(150) estado?: string;
  @IsOptional() @IsString() @MaxLength(150) municipio?: string;
  @IsOptional() @IsString() @MaxLength(150) pais?: string;
  /** Coordenadas capturadas desde el mapa (desviación aprobada 2026-08-11). */
  @IsOptional() @IsNumber() @Min(-90) @Max(90) latitud?: number;
  @IsOptional() @IsNumber() @Min(-180) @Max(180) longitud?: number;
}

/** Modificación de domicilio (QA 03/09): mismos campos del alta, todos opcionales. */
class ModificarDomicilioDto {
  @IsOptional() @IsString() @MaxLength(150) calle?: string;
  @IsOptional() @IsString() @MaxLength(30) numeroExterior?: string;
  @IsOptional() @IsString() @MaxLength(30) numeroInterior?: string;
  @IsOptional() @IsString() @MaxLength(150) cruce1?: string;
  @IsOptional() @IsString() @MaxLength(150) cruce2?: string;
  @IsOptional() @IsString() @MaxLength(150) colonia?: string;
  @IsOptional() @IsString() @MaxLength(150) estado?: string;
  @IsOptional() @IsString() @MaxLength(150) municipio?: string;
  @IsOptional() @IsString() @MaxLength(150) pais?: string;
  @IsOptional() @IsNumber() @Min(-90) @Max(90) latitud?: number;
  @IsOptional() @IsNumber() @Min(-180) @Max(180) longitud?: number;
}

/** Serializa la persona incluyendo la edad calculada (RF-GEN-008). */
function conEdad(persona: Persona) {
  return { ...persona, edad: persona.edad };
}

/**
 * La fecha de nacimiento no admite fechas FUTURAS (el backend es la
 * autoridad, RF-GEN-004). QA 03/09: hoy sí se permite (reemplaza la regla
 * "anterior al día en curso" del QA 31/08).
 */
function validarFechaNacimiento(fecha?: string): void {
  if (!fecha) return;
  const dia = fecha.slice(0, 10);
  const hoy = new Date().toISOString().slice(0, 10);
  if (dia > hoy) {
    throw new BusinessRuleException('fechaNacimiento no puede ser una fecha futura');
  }
}

@Injectable()
export class PersonasService {
  constructor(
    @InjectRepository(Persona) private readonly personas: Repository<Persona>,
    @InjectRepository(Domicilio) private readonly domicilios: Repository<Domicilio>,
    private readonly notificador: NotificadorDominio,
  ) {}

  /** RF-PER-001/002: listado con búsqueda por nombre, apellidos, alias y CURP; paginado (DP-010). */
  async buscar(query: BuscarPersonasQuery) {
    const qb = this.personas.createQueryBuilder('p');
    if (query.curp) {
      qb.andWhere('UPPER(p.curp) = UPPER(:curp)', { curp: query.curp.trim() });
    }
    if (query.buscar) {
      const texto = `%${query.buscar.trim()}%`;
      qb.andWhere(
        new Brackets((w) =>
          w
            .where('p.primerNombre ILIKE :texto', { texto })
            .orWhere('p.apellidoPaterno ILIKE :texto', { texto })
            .orWhere('p.apellidoMaterno ILIKE :texto', { texto })
            .orWhere('p.alias ILIKE :texto', { texto }),
        ),
      );
    }
    qb.orderBy('p.idPersona', 'DESC')
      .skip((query.page - 1) * query.limit)
      .take(query.limit);
    const [items, total] = await qb.getManyAndCount();
    const ubicaciones = await this.ubicacionesActuales(items.map((p) => p.idPersona));
    return paginate(
      items.map((p) => ({
        ...conEdad(p),
        ubicacionFisica: ubicaciones.get(p.idPersona)?.nombre ?? null,
      })),
      total,
      query,
    );
  }

  /**
   * Ubicación física del PPL (QA 03/09): centro del último ingreso/egreso no
   * descartado — si es un INGRESO está en ese centro; si no, está en libertad.
   * Mismo criterio que el mapa Penitenciarios (P11). Sin registros → null.
   *
   * Devuelve también el id del centro (no solo el nombre) porque el alta de
   * traslados precarga con él su centro de origen.
   */
  private async ubicacionesActuales(
    ids: string[],
  ): Promise<Map<string, { nombre: string; idCentro: string | null }>> {
    if (ids.length === 0) return new Map();
    const filas: Array<{ idPersona: string; tipo: string; idCentro?: string; centro?: string }> =
      await this.personas.query(
        `SELECT u."idPersona", t.nombre AS tipo, u."idCentroPenitenciario" AS "idCentro",
                c.nombre AS centro
         FROM (
           SELECT DISTINCT ON (ie."idPersona")
                  ie."idPersona", ie."idTipoIngresoEgreso", ie."idCentroPenitenciario"
           FROM ingreso_egreso ie
           WHERE ie."idPersona" = ANY($1) AND ie."estadoRevision" <> 'DESCARTADO'
           ORDER BY ie."idPersona", ie.fecha DESC, ie."idIngresoEgreso" DESC
         ) u
         JOIN tipo_ingreso_egreso t ON t."idTipoIngresoEgreso" = u."idTipoIngresoEgreso"
         LEFT JOIN centros c ON c."idCentro" = u."idCentroPenitenciario"`,
        [ids],
      );
    return new Map(
      filas.map((f) => {
        const dentro = f.tipo === 'INGRESO';
        return [
          f.idPersona,
          {
            nombre: dentro ? (f.centro ?? 'CENTRO NO ESPECIFICADO') : 'EN LIBERTAD',
            idCentro: dentro ? (f.idCentro ?? null) : null,
          },
        ];
      }),
    );
  }

  /** RF-PER-003: alta con idPersona UUID; la edad nunca se persiste. */
  async crear(dto: CrearPersonaDto) {
    validarFechaNacimiento(dto.fechaNacimiento);
    const persona = await this.personas.save(
      this.personas.create({ ...dto, curp: dto.curp.toUpperCase() }),
    );
    this.notificador.difundir(
      'Persona registrada',
      `Se registró a ${persona.primerNombre} ${persona.apellidoPaterno ?? ''}`.trim(),
      `/personas/${persona.idPersona}`,
    );
    return conEdad(persona);
  }

  /** RF-PER-004: detalle con domicilios; las secciones operativas se consultan en sus módulos. */
  async detalle(idPersona: string) {
    const persona = await this.obtener(idPersona);
    const domicilios = await this.domicilios.find({ where: { idPersona } });
    const ubicaciones = await this.ubicacionesActuales([idPersona]);
    const ubicacion = ubicaciones.get(idPersona);
    return {
      ...conEdad(persona),
      domicilios,
      ubicacionFisica: ubicacion?.nombre ?? null,
      /** Centro donde está ahora; precarga el origen al registrar un traslado. */
      idCentroActual: ubicacion?.idCentro ?? null,
    };
  }

  async obtener(idPersona: string): Promise<Persona> {
    const persona = await this.personas.findOne({ where: { idPersona } });
    if (!persona) throw new EntityNotFoundException('Persona', idPersona);
    return persona;
  }

  /** RF-PER-005: modificación respetando tipos y longitudes del modelo. */
  async modificar(idPersona: string, dto: ModificarPersonaDto) {
    validarFechaNacimiento(dto.fechaNacimiento);
    const persona = await this.obtener(idPersona);
    Object.assign(persona, dto, dto.curp ? { curp: dto.curp.toUpperCase() } : {});
    return this.personas.save(persona).then(conEdad);
  }

  // NOTA (pendiente P4/DP-005): NO existe baja de personas. El modelo no
  // define campo de estado y la regla exacta está bloqueada; no se inventa.

  /** RF-PER-006/007: domicilios múltiples por persona. */
  async agregarDomicilio(idPersona: string, dto: CrearDomicilioDto) {
    await this.obtener(idPersona); // la FK exige persona existente
    return this.domicilios.save(this.domicilios.create({ ...dto, idPersona }));
  }

  async listarDomicilios(idPersona: string) {
    await this.obtener(idPersona);
    return this.domicilios.find({ where: { idPersona } });
  }

  /** QA 03/09: los domicilios registrados deben poder corregirse. */
  async modificarDomicilio(idPersona: string, idDomicilio: string, dto: ModificarDomicilioDto) {
    const domicilio = await this.domicilios.findOne({ where: { idDomicilio, idPersona } });
    if (!domicilio) throw new EntityNotFoundException('Domicilio', idDomicilio);
    Object.assign(domicilio, dto);
    return this.domicilios.save(domicilio);
  }
}

@ApiTags('personas')
@ApiBearerAuth()
@Controller('personas')
export class PersonasController {
  constructor(private readonly service: PersonasService) {}

  @Get()
  @RequirePermissions('personas:consultar')
  @ApiOperation({ summary: 'Buscar personas por nombre, apellidos, alias o CURP (paginado)' })
  buscar(@Query() query: BuscarPersonasQuery) {
    return this.service.buscar(query);
  }

  @Get(':idPersona')
  @RequirePermissions('personas:consultar')
  @ApiOperation({ summary: 'Detalle de la persona con edad calculada y domicilios' })
  detalle(@Param('idPersona') idPersona: string) {
    return this.service.detalle(idPersona);
  }

  @Post()
  @RequirePermissions('personas:crear')
  @Idempotent(RETENCION_IDEMPOTENCIA_S)
  @ApiHeader({ name: 'Idempotency-Key', required: true, description: 'Clave de idempotencia (UUID)' })
  @ApiOperation({ summary: 'Alta de persona (DP-007: nombre, CURP y fecha de nacimiento obligatorios)' })
  crear(@Body() dto: CrearPersonaDto) {
    return this.service.crear(dto);
  }

  @Patch(':idPersona')
  @RequirePermissions('personas:modificar')
  @ApiOperation({ summary: 'Modificar datos de la persona' })
  modificar(@Param('idPersona') idPersona: string, @Body() dto: ModificarPersonaDto) {
    return this.service.modificar(idPersona, dto);
  }

  @Get(':idPersona/domicilios')
  @RequirePermissions('personas:consultar')
  @ApiOperation({ summary: 'Domicilios de la persona' })
  domicilios(@Param('idPersona') idPersona: string) {
    return this.service.listarDomicilios(idPersona);
  }

  @Post(':idPersona/domicilios')
  @AltaIdempotente()
  @RequirePermissions('personas:modificar')
  @ApiOperation({ summary: 'Agregar un domicilio (números alfanuméricos como 12-A o S/N)' })
  agregarDomicilio(@Param('idPersona') idPersona: string, @Body() dto: CrearDomicilioDto) {
    return this.service.agregarDomicilio(idPersona, dto);
  }

  @Patch(':idPersona/domicilios/:idDomicilio')
  @RequirePermissions('personas:modificar')
  @ApiOperation({ summary: 'Modificar un domicilio registrado (QA 03/09)' })
  modificarDomicilio(
    @Param('idPersona') idPersona: string,
    @Param('idDomicilio') idDomicilio: string,
    @Body() dto: ModificarDomicilioDto,
  ) {
    return this.service.modificarDomicilio(idPersona, idDomicilio, dto);
  }
}

@Module({
  imports: [DatabaseModule.forFeature([Persona, Domicilio])],
  controllers: [PersonasController],
  providers: [PersonasService],
  exports: [PersonasService],
})
export class PersonasModule {}
