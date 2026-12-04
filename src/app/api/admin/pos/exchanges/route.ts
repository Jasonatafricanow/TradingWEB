import { NextRequest, NextResponse } from 'next/server';

import { parsePosJson, posApiErrorResponse } from '@/services/admin/pos-api-response';
import { parsePosExchangeRequest } from '@/services/admin/pos-contracts';
import { PosApiError } from '@/services/admin/pos-errors';
import { exchangePosOrder } from '@/services/admin/pos-exchange-service';
import { requirePosOperatorSession } from '@/services/admin/pos-operator-session-service';
import { requirePosAccountUser } from '../_pos-account-auth';

export async function POST(request: NextRequest) {
  try {
    const user = await requirePosAccountUser(request);
    const operator = await requirePosOperatorSession(request, user.id);
    const body = parsePosExchangeRequest(await parsePosJson(request));
    if (body.store_id !== operator.storeId || body.replacement.staff_id !== operator.staffId) {
      throw new PosApiError('OPERATOR_MISMATCH', 'Operator session does not match exchange request', 403);
    }
    const data = await exchangePosOrder({ ...body, account_user_id: user.id, operator });
    return NextResponse.json({ data }, { status: 201 });
  } catch (error) {
    return posApiErrorResponse(error);
  }
}
