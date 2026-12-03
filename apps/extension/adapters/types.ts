import type { FormBuilder } from '@job-crawler/contracts';
import type { PageField } from '@/lib/page';
import type { Control } from './dom';

export interface ScannedField extends PageField {
  control: Control;
  /** Turns the profile's value into what this field takes (a phone number without the code the form shows). */
  format?: (value: string) => string;
}

/** Hand-written fill logic for one form builder. */
export interface Adapter {
  builder: FormBuilder;
  /** Whether this page holds the builder's application form. */
  detect(): boolean;
  /** Every field the person would see, in page order. */
  scan(): Promise<ScannedField[]>;
  /**
   * For a form shown one page at a time: which page this is, or null when there is none. The content script tells the
   * side panel when it changes, and the new page is scanned.
   */
  step?(): string | null;
}
