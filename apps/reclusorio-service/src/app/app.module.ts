import { Module } from '@nestjs/common';
import { APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { AppConfigModule } from '@icms/config';
import { LoggingModule } from '@icms/logging';
import { ObservabilityModule } from '@icms/observability';
import {
  SharedAuthModule,
  JwtAuthGuard,
  PermissionsGuard,
  RolesGuard,
  TenantContextInterceptor,
} from '@icms/auth';
import { DatabaseModule } from '@icms/database';
import { MessagingModule, OutboxModule, OutboxEvent, InboxEvent } from '@icms/messaging';
import { RedisModule, IdempotencyInterceptor } from '@icms/redis';
import { ENTIDADES_RECLUSORIO } from './entities';
import { CatalogosModule } from './catalogos/catalogos.module';
import { PersonasModule } from './personas/personas.module';
import { ElementosModule } from './elementos/elementos.module';
import { IngresosMovimientosModule } from './actividades/ingresos-movimientos.module';
import { AudienciasTrasladosModule } from './actividades/audiencias-traslados.module';
import { IncidenciasModule } from './incidencias/incidencias.module';
import { ArchivosModule } from './archivos/archivos.module';
import { ReportesModule } from './reportes/reportes.module';
import { NotificadorDominioModule } from './notificaciones/notificador-dominio';
import { CatalogSeederService } from './seeds/seeder.service';
import { Init1786043245489 } from '../migrations/1786043245489-Init';
import { DomicilioCoordenadas1786457865399 } from '../migrations/1786457865399-DomicilioCoordenadas';
import { CentroCoordenadas1786480000000 } from '../migrations/1786480000000-CentroCoordenadas';
import { EstadoRevision1786500000000 } from '../migrations/1786500000000-EstadoRevision';
import { PersonaFechaRegistro1786600000000 } from '../migrations/1786600000000-PersonaFechaRegistro';
import { TrasladoCentroOrigen1786700000000 } from '../migrations/1786700000000-TrasladoCentroOrigen';
import { Bitacora1786800000000 } from '../migrations/1786800000000-Bitacora';
import { AdscripcionesCatalogo1786900000000 } from '../migrations/1786900000000-AdscripcionesCatalogo';
import { ConfiguracionAlertas1787000000000 } from '../migrations/1787000000000-ConfiguracionAlertas';
import { AlertaAudiencia, Configuracion } from './entities/configuracion.entities';
import { AlertasAudienciaModule } from './alertas/alertas-audiencia.module';
import { Bitacora } from './bitacora/bitacora.entity';
import { BitacoraModule } from './bitacora/bitacora.module';

/**
 * Servicio de dominio del Sistema de Control Penitenciario.
 * Base de datos propia (`reclusorio`) con el esquema EXACTO del Modelo de
 * Datos Consolidado. La seguridad (JWT/JWKS), permisos, idempotencia y
 * errores RFC 9457 vienen de la plataforma base.
 */
@Module({
  imports: [
    AppConfigModule,
    LoggingModule,
    ObservabilityModule,
    SharedAuthModule,
    RedisModule,
    MessagingModule.forRoot(),
    DatabaseModule.forRoot({
      database: 'reclusorio',
      // Configuracion y AlertaAudiencia: P16, fuera del Modelo de Datos (como Bitacora).
      entities: [...ENTIDADES_RECLUSORIO, Bitacora, Configuracion, AlertaAudiencia, OutboxEvent, InboxEvent],
      // Como clase importada para que webpack la incluya en el bundle; en
      // producción se ejecuta al arrancar (en dev el esquema lo crea synchronize).
      migrations: [
        Init1786043245489,
        DomicilioCoordenadas1786457865399,
        CentroCoordenadas1786480000000,
        EstadoRevision1786500000000,
        PersonaFechaRegistro1786600000000,
        TrasladoCentroOrigen1786700000000,
        Bitacora1786800000000,
        AdscripcionesCatalogo1786900000000,
        ConfiguracionAlertas1787000000000,
      ],
    }),
    OutboxModule.forRoot({ withRelay: true }),
    NotificadorDominioModule,
    CatalogosModule,
    PersonasModule,
    ElementosModule,
    IngresosMovimientosModule,
    AudienciasTrasladosModule,
    IncidenciasModule,
    ReportesModule,
    ArchivosModule,
    BitacoraModule,
    AlertasAudienciaModule,
  ],
  providers: [
    { provide: APP_GUARD, useClass: JwtAuthGuard },
    // RF-SEG-002: los permisos se verifican SIEMPRE en el backend.
    { provide: APP_GUARD, useClass: RolesGuard },
    { provide: APP_GUARD, useClass: PermissionsGuard },
    { provide: APP_INTERCEPTOR, useClass: TenantContextInterceptor },
    { provide: APP_INTERCEPTOR, useClass: IdempotencyInterceptor },
    CatalogSeederService,
  ],
})
export class AppModule {}
