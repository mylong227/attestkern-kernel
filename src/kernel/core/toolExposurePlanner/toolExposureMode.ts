
/**
 * 工具暴露模式：`off` 不干预（逃生口）；`plan` 按类别相关性规划（默认）；
 * `monotonic` 稳定杠杆（M93）：规划语义 + **可见集只增不减**——详见 {@link ToolExposurePlanner.planStable}。
 */
export type ToolExposureMode = 'off' | 'plan' | 'monotonic';
