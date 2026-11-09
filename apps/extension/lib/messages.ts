import type {
  CoverLetter,
  CvUploadResponse,
  JobDetail,
  JobFeedbackAction,
  JobList,
  JobListQuery,
  MeResponse,
  PingResult,
  Profile,
  ProfileData,
  ProfileList,
} from '@job-seeker/contracts';
import type { AutofillView, FormView } from './autofill';

// The panel asks; the service worker answers. The panel never sees a token and never calls the api itself.
export interface Requests {
  'session.get': MeResponse | null;
  'session.signIn': MeResponse;
  'session.signOut': null;
  'mastra.ping': PingResult;
  'profiles.list': ProfileList;
  'profiles.get': Profile;
  'profiles.create': Profile;
  'profiles.update': Profile;
  'profiles.activate': Profile;
  'profiles.delete': null;
  'profiles.cvUploadUrl': CvUploadResponse;
  'profiles.cvUploaded': Profile;
  'profiles.cvText': Profile;
  'jobs.list': JobList;
  'jobs.get': JobDetail;
  'jobs.setFeedback': null;
  'autofill.start': AutofillView;
  'autofill.answer': FormView;
  'coverLetters.write': CoverLetter;
  'autofill.cover': FormView;
}
export type RequestType = keyof Requests;

export interface ProfileRef {
  profileId: string;
}
export interface JobRef {
  profileId: string;
  jobId: string;
}
/** What a request carries, for those that carry anything. */
export interface Inputs {
  'profiles.get': ProfileRef;
  'profiles.create': { name: string };
  'profiles.update': ProfileRef & { data: ProfileData };
  'profiles.activate': ProfileRef;
  'profiles.delete': ProfileRef;
  /** The panel PUTs the file itself: a File can't be sent to the service worker. The URL carries no token. */
  'profiles.cvUploadUrl': ProfileRef & { fileName: string; size: number };
  'profiles.cvUploaded': ProfileRef & { fileName: string };
  'profiles.cvText': ProfileRef & { text: string };
  'jobs.list': JobListQuery & { profileId: string };
  'jobs.get': JobRef;
  /** A null action takes the feedback back. */
  'jobs.setFeedback': JobRef & { action: JobFeedbackAction | null };
  /** The tab the panel opened, or was on. The panel asks for the site's permission first: that needs a click. */
  'autofill.start': ProfileRef & { tabId: number; jobId: string | null };
  /** The panel keeps the view: the service worker can be stopped between questions. */
  'autofill.answer': { view: FormView; answer: string; save: boolean };
  /** The letter kept for the job, or a new one when fresh. */
  'coverLetters.write': JobRef & { fresh: boolean };
  /** Keeps the letter as the person left it, and puts it in the form's cover letter fields. */
  'autofill.cover': { view: FormView; jobId: string; text: string };
}
export type InputOf<T extends RequestType> = T extends keyof Inputs ? Inputs[T] : undefined;
export interface Message<T extends RequestType = RequestType> {
  type: T;
  input: InputOf<T>;
}

export type ErrorCode = 'signed_out' | 'cancelled' | 'unreachable' | 'failed';
export type Reply<T> = { ok: true; data: T } | { ok: false; code: ErrorCode; message: string };
