/** 定义悬浮球装扮持久化与选择能力，界面不直接接触原生文件存储。 */

import type {
  BubbleSkin,
  ImportBubbleSkinInput,
  UpdateBubbleSkinImageInput,
} from './BubbleSkin';

export interface IBubbleSkinRepository {
  list(): Promise<BubbleSkin[]>;
  import(input: ImportBubbleSkinInput): Promise<void>;
  updateImage(input: UpdateBubbleSkinImageInput): Promise<void>;
  rename(id: string, name: string): Promise<void>;
  delete(id: string): Promise<void>;
  select(id: string): Promise<void>;
  setSize(id: string, sizeDp: number): Promise<BubbleSkin>;
}
