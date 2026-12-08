import { Injectable } from "@nestjs/common";
import type { Tx } from "@issue-pilot/db";
import type { EventActor } from "../../common/guards/actor.js";

export interface UserLifecycleContext {
  tenantId: string;
  userId: string;
}

/** Gancho chamado na mesma transação da mudança do usuário. */
export interface UserLifecycleHook {
  /**
   * Desativação: a feature 007 registra aqui a revogação de todos os tokens de CLI do usuário. `actor` é
   * quem desativou (ator dos eventos que o gancho gravar).
   */
  onUserDeactivated?(tx: Tx, ctx: UserLifecycleContext, actor: EventActor): Promise<void>;
}

/** Registro de ganchos do ciclo de vida do usuário (outras features se registram no boot). */
@Injectable()
export class UserLifecycleHooks {
  private readonly hooks: UserLifecycleHook[] = [];

  register(hook: UserLifecycleHook): void {
    this.hooks.push(hook);
  }

  async userDeactivated(tx: Tx, ctx: UserLifecycleContext, actor: EventActor): Promise<void> {
    for (const hook of this.hooks) await hook.onUserDeactivated?.(tx, ctx, actor);
  }
}
