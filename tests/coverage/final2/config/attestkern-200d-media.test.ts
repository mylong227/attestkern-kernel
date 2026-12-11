/**
 * 分域覆盖率收口（cov-200d）· media：两条「第二来源」解析器的残差分支。
 *
 * 覆盖目标（`cov-rows9.csv` 中 media 域的未覆盖分支）：
 *  - `FfmpegStderrParser`：无输入行 / 无视频流 / 视频行缺帧率 / 帧率为 0 的保守解析；
 *  - `FfprobeJsonParser`：`avg_frame_rate` 为 `0/25`（分子为 0）时回落到 `r_frame_rate`。
 *
 * 其余 media 残差是 typed-array 在界读取的 `?? 默认值` 不可达兜底（按「结构不可达 ⇒ 删」
 * 收敛为类型断言），不加测试。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { FfmpegStderrParser } from '../../../../src/kernel/media/ffmpegStderrParser.ts';
import { FfprobeJsonParser } from '../../../../src/kernel/media/ffprobeJsonParser.ts';

test('FfmpegStderrParser：无输入行 ⇒ undefined（不猜默认值）', () => {
  assert.equal(FfmpegStderrParser.parse('nothing here\nDuration: 00:00:01.00'), undefined);
});

test('FfmpegStderrParser：有输入行但无视频流 ⇒ 只给容器与时长', () => {
  const facts = FfmpegStderrParser.parse(
    [
      `Input #0, mov,mp4,m4a,3gp, from 'in.mp4':`,
      '  Duration: 00:00:02.30, start: 0.000000, bitrate: 100 kb/s',
      '  Stream #0:0: Audio: aac (LC), 44100 Hz, stereo',
    ].join('\n'),
  );
  assert.equal(facts?.container, 'mov,mp4,m4a,3gp');
  assert.equal(facts?.durationMs, 2_300);
  assert.equal(facts?.codec, undefined);
  assert.equal(facts?.width, undefined, '没有视频行就不猜尺寸');
  assert.equal(facts?.height, undefined);
  assert.equal(facts?.frameRate, undefined);
});

test('FfmpegStderrParser：视频行缺帧率 / 帧率为 0 一律 undefined', () => {
  const noRate = FfmpegStderrParser.parse(
    [
      `Input #0, matroska,webm, from 'in.webm':`,
      '  Stream #0:0(eng): Video: vp9, yuv420p, 1280x720, 30 tbr, 1k tbn',
    ].join('\n'),
  );
  assert.equal(noRate?.codec, 'vp9');
  assert.equal(noRate?.width, 1_280);
  assert.equal(noRate?.height, 720);
  assert.equal(noRate?.frameRate, undefined);

  const zeroRate = FfmpegStderrParser.parse(
    [
      `Input #0, gif, from 'in.gif':`,
      '  Stream #0:0: Video: gif, bgra, 320x240, 0 fps, 0 tbr',
    ].join('\n'),
  );
  assert.equal(zeroRate?.frameRate, undefined, '0 fps 不当作有效帧率');
});

test('FfmpegStderrParser：完整输入摘要逐字段解析', () => {
  const facts = FfmpegStderrParser.parse(
    [
      `Input #0, mov,mp4,m4a,3gp,3g2,mj2, from 'clip.mp4':`,
      '  Duration: 01:02:03.40, start: 0.000000, bitrate: 800 kb/s',
      '  Stream #0:0[0x1](und): Video: h264 (High), yuv420p, 1920x1080, 10 fps, 10 tbr',
    ].join('\r\n'),
  );
  assert.deepEqual(facts, {
    container: 'mov,mp4,m4a,3gp,3g2,mj2',
    codec: 'h264',
    width: 1_920,
    height: 1_080,
    durationMs: 3_723_400,
    frameCount: undefined,
    frameRate: 10,
  });
});

test('FfprobeJsonParser：avg_frame_rate 分子为 0 时回落 r_frame_rate', () => {
  const text = JSON.stringify({
    streams: [
      {
        codec_type: 'video',
        codec_name: 'h264',
        width: 320,
        height: 240,
        avg_frame_rate: '0/25',
        r_frame_rate: '25/1',
        duration: '2.500000',
      },
    ],
    format: { format_name: 'mov,mp4,m4a,3gp,3g2,mj2', duration: '2.500000' },
  });
  const facts = FfprobeJsonParser.parse(text);
  assert.equal(facts?.frameRate, 25);
  assert.equal(facts?.durationMs, 2_500);
  assert.equal(facts?.frameCount, 63, '2.5s × 25fps 取整');
});

test('FfprobeJsonParser：非对象 JSON / 无视频流 ⇒ undefined', () => {
  assert.equal(FfprobeJsonParser.parse('[]'), undefined);
  assert.equal(FfprobeJsonParser.parse('not json'), undefined);
  assert.equal(
    FfprobeJsonParser.parse(
      JSON.stringify({ streams: [{ codec_type: 'audio', codec_name: 'aac' }] }),
    ),
    undefined,
  );
});
