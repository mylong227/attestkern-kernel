
/** 策略动作（M99 起 `require-approval` 落地为真确认门：enforce 档走 ApprovalPort 取人工/策略确认）。 */
export type CapFlowAction = 'deny' | 'require-approval';
