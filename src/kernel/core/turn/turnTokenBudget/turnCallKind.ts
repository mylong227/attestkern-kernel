/** 回合内一次模型调用的用途：给不给收尾留软限余量、输入怎么估，只由它决定（取代两个耦合的布尔参数）。 */
export type TurnCallKind = 'step' | 'finalizing' | 'auxiliary';
