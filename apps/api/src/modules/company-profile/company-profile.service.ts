// Perfil da empresa (RF-007, feature 004): um documento por tenant, substituído por inteiro a cada PUT.
// A linha nasce no primeiro salvamento; antes disso o GET devolve o perfil vazio.
import { Inject, Injectable } from "@nestjs/common";
import type { CompanyProfile, CompanyProfileInput } from "@issue-pilot/contracts";
import {
  appendEvent,
  companyProfilesRepo,
  type CompanyProfileRow,
  type DbClient,
} from "@issue-pilot/db";
import {
  companyProfileChanges,
  EMPTY_COMPANY_PROFILE,
  type CompanyProfileState,
} from "@issue-pilot/domain";
import { uuidv7 } from "uuidv7";
import type { UserAuth } from "../../common/guards/auth.types.js";
import { DB_CLIENT } from "../../infra/tokens.js";

const toState = (row: CompanyProfileRow | null): CompanyProfileState =>
  row
    ? {
        companyDescription: row.companyDescription,
        domainGlossary: row.domainGlossary,
        definitionOfReady: row.definitionOfReady,
        definitionOfDone: row.definitionOfDone,
        prStandard: row.prStandard,
      }
    : EMPTY_COMPANY_PROFILE;

const toProfile = (state: CompanyProfileState): CompanyProfile => ({
  companyDescription: state.companyDescription,
  domainGlossary: [...state.domainGlossary],
  definitionOfReady: [...state.definitionOfReady],
  definitionOfDone: [...state.definitionOfDone],
  prStandard: state.prStandard,
});

/** Linha do banco (ou nada) → `CompanyProfile` do contrato; usado também pelo contexto da spec (feature 011). */
export const companyProfileOf = (row: CompanyProfileRow | null): CompanyProfile =>
  toProfile(toState(row));

@Injectable()
export class CompanyProfileService {
  constructor(@Inject(DB_CLIENT) private readonly db: DbClient) {}

  async get(auth: UserAuth): Promise<CompanyProfile> {
    const row = await this.db.withTenant(auth.tenantId, (tx) =>
      companyProfilesRepo.findCompanyProfile(tx),
    );
    return toProfile(toState(row));
  }

  /** O guard já conferiu `company_profile.manage`. O evento leva só os nomes dos campos que mudaram. */
  async replace(auth: UserAuth, input: CompanyProfileInput): Promise<CompanyProfile> {
    return this.db.withTenant(auth.tenantId, async (tx) => {
      const before = toState(await companyProfilesRepo.findCompanyProfile(tx));
      const after = toState(
        await companyProfilesRepo.upsertCompanyProfile(tx, {
          id: uuidv7(),
          tenantId: auth.tenantId,
          ...input,
        }),
      );
      await appendEvent(tx, {
        tenantId: auth.tenantId,
        eventType: "company_profile.updated",
        actorType: "user",
        actorId: auth.userId,
        payload: { changed: companyProfileChanges(before, after) },
      });
      return toProfile(after);
    });
  }
}
