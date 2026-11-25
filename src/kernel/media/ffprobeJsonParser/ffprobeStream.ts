
/** ffprobe JSON 里流对象的形状（只声明用得到的字段，其余忽略）。 */
export interface FfprobeStream {
  readonly codec_type?: string;
  readonly codec_name?: string;
  readonly width?: number;
  readonly height?: number;
  readonly avg_frame_rate?: string;
  readonly r_frame_rate?: string;
  readonly nb_frames?: string;
  readonly duration?: string;
  readonly nb_read_frames?: string;
}
