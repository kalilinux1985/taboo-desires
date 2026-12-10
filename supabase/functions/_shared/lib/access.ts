import { AppError } from "../core/errors.ts";
import type { QueryCtx } from "../core/functions.ts";
import { isAgeVerified } from "../domain/age.ts";
import { requireMember, type Member } from "./auth.ts";
import { getPlan } from "./subscription.ts";
import {
  capabilities,
  deniedMessage,
  type Capabilities,
} from "../domain/accounts.ts";

export async function getCapabilities(
  ctx: QueryCtx,
  me: Member,
): Promise<Capabilities> {
  const isPro = (await getPlan(ctx, me._id)) === "pro";
  return capabilities(
    me.profile.accountType,
    isPro,
    me.user.role === "admin",
    isAgeVerified(me.profile.verifiedAgeConfirmed),
  );
}

/** Throws a FORBIDDEN error with an upgrade hint unless the member may perform the action. */
export async function requireCapability(
  ctx: QueryCtx,
  action: keyof Capabilities,
): Promise<Member> {
  const me = await requireMember(ctx);
  const can = await getCapabilities(ctx, me);
  if (!can[action]) {
    throw new AppError({
      code: "FORBIDDEN",
      message: deniedMessage(
        action,
        me.profile.accountType,
        isAgeVerified(me.profile.verifiedAgeConfirmed),
      ),
    });
  }
  return me;
}
