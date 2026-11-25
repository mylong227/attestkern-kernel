import type { ScreenshotSession } from "./screenshotSession.ts";

/** 会话工厂（每次工具实例只建一次）。 */
export type ScreenshotSessionFactory = () => ScreenshotSession;
