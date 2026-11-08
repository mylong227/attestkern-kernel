/** 输出格式（`jpeg` 体积小、适合连续色调；`png` 无损、适合含文字/UI 的录屏）。 */
export const VIDEO_FRAME_FORMATS = ['jpeg', 'png'] as const;

export type VideoFrameFormat = (typeof VIDEO_FRAME_FORMATS)[number];
