// Primeiros passos do usuário (feature 016, RF-030): junta os fatos e deixa a regra com o domínio.
import { Inject, Injectable } from "@nestjs/common";
import type { FirstSteps } from "@issue-pilot/contracts";
import { cliTokensRepo, identityRepo, type DbClient, type Tx } from "@issue-pilot/db";
import { firstStepsFor, isInformativeStep, type FirstStepId } from "@issue-pilot/domain";
import { ApiError } from "../../common/errors/api-error.js";
import type { UserAuth } from "../../common/guards/auth.types.js";
import { DB_CLIENT } from "../../infra/tokens.js";

@Injectable()
export class FirstStepsService {
  constructor(@Inject(DB_CLIENT) private readonly db: DbClient) {}

  get(auth: UserAuth): Promise<FirstSteps> {
    return this.db.withTenant(auth.tenantId, (tx) => this.read(tx, auth));
  }

  private async read(tx: Tx, auth: UserAuth): Promise<FirstSteps> {
    const user = (await identityRepo.findUserById(tx, auth.userId)) ?? auth.user;
    const tokens = await cliTokensRepo.listActiveForUser(tx, auth.userId, new Date());
    return firstStepsFor(auth.permissions, {
      trackerAccountLinked: user.issueTrackerAccountId !== null,
      hasActiveCliToken: tokens.length > 0,
      acknowledged: user.firstStepsAcknowledged,
      dismissed: user.firstStepsDismissedAt !== null,
      onboardingStep: auth.tenant.onboardingStep ?? null,
    });
  }

  async dismiss(auth: UserAuth): Promise<void> {
    await this.db.withTenant(auth.tenantId, (tx) =>
      identityRepo.dismissFirstSteps(tx, auth.userId),
    );
  }

  /** Só passo informativo que cabe às permissões do usuário: os outros saem do estado dele. */
  acknowledge(auth: UserAuth, step: FirstStepId): Promise<FirstSteps> {
    if (!isInformativeStep(step)) {
      throw ApiError.validation("Este passo é marcado pelo sistema.");
    }
    return this.db.withTenant(auth.tenantId, async (tx) => {
      const current = await this.read(tx, auth);
      if (!current.steps.some((item) => item.id === step)) throw ApiError.notFound();
      await identityRepo.acknowledgeFirstStep(tx, auth.userId, step);
      return this.read(tx, auth);
    });
  }
}
