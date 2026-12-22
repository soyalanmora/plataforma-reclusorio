import {
  Body,
  Controller,
  Get,
  Injectable,
  Module,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { InjectRepository } from '@nestjs/typeorm';
import { Brackets, Repository } from 'typeorm';
import { IsOptional, IsString, IsUUID, MaxLength } from 'class-validator';
import { DatabaseModule } from '@icms/database';
import { EntityNotFoundException, PaginationQueryDto, paginate } from '@icms/common';
import { RequirePermissions } from '@icms/auth';
import { Elemento } from '../entities/persona.entities';
import { Adscripcion } from '../entities/catalogos-administrables.entities';
import { ValidadorCatalogos } from '../actividades/validador-catalogos.service';

class CrearElementoDto {
  @IsOptional() @IsString() @MaxLength(50) grado?: string;
  @IsString() @MaxLength(100) primerNombre!: string;
  @IsString() @MaxLength(100) apellidoPaterno!: string;
  @IsOptional() @IsString() @MaxLength(100) apellidoMaterno?: string;
  /** VARCHAR(50): admite letras y ceros iniciales (RF-ELE-003). */
  @IsOptional() @IsString() @MaxLength(50) numeroElemento?: string;
  /** UUID del catálogo administrable `adscripciones` (P15); debe estar activo. */
  @IsOptional() @IsUUID() idAdscripcion?: string | null;
}

class ModificarElementoDto {
  @IsOptional() @IsString() @MaxLength(50) grado?: string;
  @IsOptional() @IsString() @MaxLength(100) primerNombre?: string;
  @IsOptional() @IsString() @MaxLength(100) apellidoPaterno?: string;
  @IsOptional() @IsString() @MaxLength(100) apellidoMaterno?: string;
  @IsOptional() @IsString() @MaxLength(50) numeroElemento?: string;
  /** null quita la adscripción; un UUID nuevo debe estar activo (P15). */
  @IsOptional() @IsUUID() idAdscripcion?: string | null;
}

/** Parámetros de la búsqueda previa (RF-ELE-001). */
class BusquedaPreviaQuery {
  @IsOptional() @IsString() @MaxLength(50) numeroElemento?: string;
  @IsOptional() @IsString() @MaxLength(200) nombre?: string;
  @IsOptional() @IsUUID() idAdscripcion?: string;
}

@Injectable()
export class ElementosService {
  constructor(
    @InjectRepository(Elemento) private readonly elementos: Repository<Elemento>,
    private readonly catalogos: ValidadorCatalogos,
  ) {}

  /**
   * Búsqueda previa (RF-ELE-001): primero por numeroElemento; si no hay
   * criterio de número, por nombre completo y adscripción. El flujo de la
   * interfaz presenta estas coincidencias ANTES de habilitar la creación
   * (RF-ELE-002: alta condicionada a confirmación del usuario).
   */
  async buscarCoincidencias(query: BusquedaPreviaQuery): Promise<Elemento[]> {
    if (query.numeroElemento?.trim()) {
      const porNumero = await this.elementos.find({
        where: { numeroElemento: query.numeroElemento.trim() },
      });
      if (porNumero.length > 0) return porNumero;
    }
    if (query.nombre?.trim() || query.idAdscripcion) {
      // QueryBuilder no aplica la relación eager: se une a mano para el nombre.
      const qb = this.elementos.createQueryBuilder('e').leftJoinAndSelect('e.adscripcion', 'a');
      if (query.nombre?.trim()) {
        const texto = `%${query.nombre.trim()}%`;
        qb.andWhere(
          new Brackets((w) =>
            w
              .where("e.primerNombre || ' ' || e.apellidoPaterno || ' ' || COALESCE(e.apellidoMaterno,'') ILIKE :texto", { texto })
              .orWhere('e.primerNombre ILIKE :texto', { texto })
              .orWhere('e.apellidoPaterno ILIKE :texto', { texto }),
          ),
        );
      }
      if (query.idAdscripcion) {
        qb.andWhere('e.idAdscripcion = :idAdscripcion', { idAdscripcion: query.idAdscripcion });
      }
      return qb.take(20).getMany();
    }
    return [];
  }

  /** Listado del módulo administrador de elementos (paginado, DP-010). */
  async listar(query: PaginationQueryDto) {
    const [items, total] = await this.elementos.findAndCount({
      skip: (query.page - 1) * query.limit,
      take: query.limit,
      order: { idElemento: 'DESC' },
    });
    return paginate(items, total, query);
  }

  async obtener(idElemento: string): Promise<Elemento> {
    const elemento = await this.elementos.findOne({ where: { idElemento } });
    if (!elemento) throw new EntityNotFoundException('Elemento', idElemento);
    return elemento;
  }

  /** RF-ELE-002/003: creación tras confirmar que no hay coincidencia válida. */
  async crear(dto: CrearElementoDto): Promise<Elemento> {
    if (dto.idAdscripcion) await this.asegurarAdscripcion(dto.idAdscripcion);
    const creado = await this.elementos.save(this.elementos.create(dto));
    return this.obtener(creado.idElemento); // con el nombre de la adscripción
  }

  async modificar(idElemento: string, dto: ModificarElementoDto): Promise<Elemento> {
    const elemento = await this.obtener(idElemento);
    const { idAdscripcion, ...datos } = dto;
    Object.assign(elemento, datos);
    if (idAdscripcion !== undefined) {
      // Una adscripción ya inactiva se conserva si no cambia (histórico);
      // solo la que se asigna de nuevo debe estar activa.
      if (idAdscripcion && idAdscripcion !== elemento.idAdscripcion) {
        await this.asegurarAdscripcion(idAdscripcion);
      }
      elemento.idAdscripcion = idAdscripcion ?? null;
      // Con la relación cargada, TypeORM guardaría el id de ESTA y no el nuevo.
      delete elemento.adscripcion;
    }
    await this.elementos.save(elemento);
    return this.obtener(idElemento);
  }

  private asegurarAdscripcion(idAdscripcion: string) {
    return this.catalogos.asegurarActivo(Adscripcion, 'idAdscripcion', idAdscripcion, 'Adscripción');
  }

  // NOTA (DP-005): la eliminación de elementos requiere borrado lógico
  // aprobado en el esquema (campo no existente en el modelo actual).
}

@ApiTags('elementos')
@ApiBearerAuth()
@Controller('elementos')
export class ElementosController {
  constructor(private readonly service: ElementosService) {}

  @Get('coincidencias')
  @RequirePermissions('elementos:consultar')
  @ApiOperation({
    summary: 'Búsqueda previa: por numeroElemento y, si no existe, por nombre y/o idAdscripcion (RF-ELE-001)',
  })
  coincidencias(@Query() query: BusquedaPreviaQuery) {
    return this.service.buscarCoincidencias(query);
  }

  @Get()
  @RequirePermissions('elementos:consultar')
  @ApiOperation({ summary: 'Listado del padrón de elementos (paginado)' })
  listar(@Query() query: PaginationQueryDto) {
    return this.service.listar(query);
  }

  @Get(':idElemento')
  @RequirePermissions('elementos:consultar')
  @ApiOperation({ summary: 'Detalle de un elemento' })
  obtener(@Param('idElemento', ParseUUIDPipe) idElemento: string) {
    return this.service.obtener(idElemento);
  }

  @Post()
  @RequirePermissions('elementos:crear')
  @ApiOperation({ summary: 'Alta condicionada: crear solo tras confirmar que no hay coincidencia (RF-ELE-002)' })
  crear(@Body() dto: CrearElementoDto) {
    return this.service.crear(dto);
  }

  @Patch(':idElemento')
  @RequirePermissions('elementos:modificar')
  @ApiOperation({ summary: 'Modificar los datos del elemento' })
  modificar(@Param('idElemento', ParseUUIDPipe) idElemento: string, @Body() dto: ModificarElementoDto) {
    return this.service.modificar(idElemento, dto);
  }
}

@Module({
  imports: [DatabaseModule.forFeature([Elemento, Adscripcion])],
  controllers: [ElementosController],
  providers: [ElementosService, ValidadorCatalogos],
  exports: [ElementosService],
})
export class ElementosModule {}
