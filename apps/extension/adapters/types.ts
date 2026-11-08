import type { FormBuilder } from '@job-seeker/contracts';
import type { PageField } from '@/lib/page';
import type { Control } from './dom';

export interface ScannedField extends PageField {
  control: Control;
}

/** Hand-written fill logic for one form builder. */
export interface Adapter {
  builder: FormBuilder;
  /** Whether this page holds the builder's application form. */
  detect(): boolean;
  /** Every field the person would see, in page order. */
  scan(): Promise<ScannedField[]>;
}
