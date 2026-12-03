import {
  Global,
  Inject,
  Module,
  type DynamicModule,
  type OnApplicationShutdown,
} from "@nestjs/common";
import { createDbClient, type DbClient } from "@issue-pilot/db";
import { createIdentityProvider, type IdentityProvider } from "@issue-pilot/integrations";
import { loadConfig, type AppConfig } from "../config.js";
import { APP_CONFIG, DB_CLIENT, IDENTITY_PROVIDER } from "./tokens.js";

/** Dependências substituíveis (testes injetam o fake de identidade e o próprio DbClient). */
export interface InfraOverrides {
  identityProvider?: IdentityProvider;
  db?: DbClient;
}

class DbLifecycle implements OnApplicationShutdown {
  constructor(
    @Inject(DB_CLIENT) private readonly db: DbClient,
    private readonly owned: boolean,
  ) {}

  async onApplicationShutdown(): Promise<void> {
    if (this.owned) await this.db.close();
  }
}

@Global()
@Module({})
export class InfraModule {
  static register(overrides: InfraOverrides = {}): DynamicModule {
    return {
      module: InfraModule,
      providers: [
        { provide: APP_CONFIG, useFactory: (): AppConfig => loadConfig() },
        {
          provide: DB_CLIENT,
          inject: [APP_CONFIG],
          useFactory: (config: AppConfig): DbClient =>
            overrides.db ?? createDbClient(config.databaseUrl),
        },
        {
          // Recusa IDENTITY_PROVIDER=fake fora de NODE_ENV=test: a API não sobe.
          provide: IDENTITY_PROVIDER,
          useFactory: (): IdentityProvider =>
            overrides.identityProvider ?? createIdentityProvider(process.env),
        },
        {
          provide: DbLifecycle,
          inject: [DB_CLIENT],
          useFactory: (db: DbClient) => new DbLifecycle(db, !overrides.db),
        },
      ],
      exports: [APP_CONFIG, DB_CLIENT, IDENTITY_PROVIDER],
    };
  }
}
