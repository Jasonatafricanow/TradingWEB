import { NextRequest, NextResponse } from 'next/server';

import { parsePosJson, posApiErrorResponse } from '@/services/admin/pos-api-response';
import { parsePosRefundRequest } from '@/services/admin/pos-contracts';
import { PosApiError } from '@/services/admin/pos-errors';
import { requirePosOperatorSession } from '@/services/admin/pos-operator-session-service';
import { refundPosOrder } from '@/services/admin/refund-service';
import { requirePosAccountUser } from '../../../_pos-account-auth';

export async function POST(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  try {
    const user = await requirePosAccountUser(request);
    const operator = await requirePosOperatorSession(request, user.id);
    const body = parsePosRefundRequest(await parsePosJson(request));
    if (body.store_id !== operator.storeId) {
      throw new PosApiError('OPERATOR_MISMATCH', 'Operator session does not match refund request', 403);
    }
    const { id } = await context.params;
    const data = await refundPosOrder({ ...body, order_id: id, account_user_id: user.id, operator });
    return NextResponse.json({ data }, { status: 201 });
  } catch (error) {
    return posApiErrorResponse(error);
  }
}
