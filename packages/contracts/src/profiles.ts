import { z } from 'zod';

export const ProfileId = z.uuid();

// What a profile holds: null or empty means "not known". The api's request size limit keeps it small.
const Known = z.string().nullable();

export const ExperienceEntry = z.object({
  title: Known,
  company: Known,
  location: Known,
  /** As YYYY-MM when the CV gives a month, YYYY when only a year. */
  startDate: Known,
  /** null with `startDate` set: the current job. */
  endDate: Known,
  description: Known,
});
export type ExperienceEntry = z.infer<typeof ExperienceEntry>;

export const EducationEntry = z.object({
  institution: Known,
  qualification: Known,
  startDate: Known,
  endDate: Known,
});
export type EducationEntry = z.infer<typeof EducationEntry>;

export const ProfileData = z.object({
  basics: z.object({
    fullName: Known,
    email: Known,
    phone: Known,
    location: Known,
    linkedinUrl: Known,
    websiteUrl: Known,
    summary: Known,
  }),
  /** Target job titles. */
  roles: z.array(z.string()),
  skills: z.array(z.string()),
  experience: z.array(ExperienceEntry),
  education: z.array(EducationEntry),
  preferences: z.object({
    /** As the person says it: "R 65 000" or "US$ 4 000". */
    expectedSalary: Known,
    noticePeriod: Known,
    allowedToWorkIn: z.array(z.string()),
  }),
});
export type ProfileData = z.infer<typeof ProfileData>;

export const EMPTY_PROFILE_DATA: ProfileData = {
  basics: {
    fullName: null,
    email: null,
    phone: null,
    location: null,
    linkedinUrl: null,
    websiteUrl: null,
    summary: null,
  },
  roles: [],
  skills: [],
  experience: [],
  education: [],
  preferences: { expectedSalary: null, noticePeriod: null, allowedToWorkIn: [] },
};

/** The fields shown as "needs you" while empty. */
export const CORE_FIELDS = [
  'basics.fullName',
  'basics.email',
  'basics.phone',
  'basics.location',
  'roles',
  'skills',
  'experience',
  'education',
  'preferences.expectedSalary',
  'preferences.noticePeriod',
  'preferences.allowedToWorkIn',
] as const;
export const CoreField = z.enum(CORE_FIELDS);
export type CoreField = z.infer<typeof CoreField>;

/** A parsed CV: the profile, and the fields the cv-parser agent flagged. */
export const ParsedCv = z.object({ profile: ProfileData, missing: z.array(CoreField) });
export type ParsedCv = z.infer<typeof ParsedCv>;

// none: no CV yet. pending: queued. parsing: the worker has it. ready: parsed. failed: see parseError.
export const ParseStatus = z.enum(['none', 'pending', 'parsing', 'ready', 'failed']);
export type ParseStatus = z.infer<typeof ParseStatus>;

export const Profile = z.object({
  id: ProfileId,
  name: z.string(),
  isActive: z.boolean(),
  data: ProfileData,
  missing: z.array(CoreField),
  /** The uploaded file's name; the bucket key stays on the server. */
  cvFileName: z.string().nullable(),
  parseStatus: ParseStatus,
  /** Fit to show to the person. */
  parseError: z.string().nullable(),
  /** Whether the vector for matching is up to date with a saved profile. */
  embedded: z.boolean(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
});
export type Profile = z.infer<typeof Profile>;

export const ProfileList = z.object({ profiles: z.array(Profile) });
export type ProfileList = z.infer<typeof ProfileList>;

const ProfileName = z.string().trim().min(1).max(100);

export const CreateProfileRequest = z.object({ name: ProfileName });
export type CreateProfileRequest = z.infer<typeof CreateProfileRequest>;

export const UpdateProfileRequest = z
  .object({ name: ProfileName, data: ProfileData })
  .partial()
  .refine((v) => v.name !== undefined || v.data !== undefined, 'Nothing to change');
export type UpdateProfileRequest = z.infer<typeof UpdateProfileRequest>;

// CVs: the formats in the plan, plus old binary Word (word-extractor, as in Side'ish). LinkedIn's "Save to PDF" is a PDF.
export const CV_EXTENSIONS = ['.pdf', '.docx', '.doc', '.txt'] as const;
export const MAX_CV_BYTES = 10 * 1024 * 1024;
/** About 15 000 tokens, far longer than any CV: this is what a parse can cost at most. */
export const MAX_CV_TEXT_CHARS = 60_000;

/** The reason a file name can't be a CV, or null when it can. */
export function checkCvFileName(fileName: string): string | null {
  const lower = fileName.toLowerCase();
  if (CV_EXTENSIONS.some((ext) => lower.endsWith(ext) && lower.length > ext.length)) return null;
  return `Use a ${CV_EXTENSIONS.join(', ')} file`;
}

const CvFileName = z.string().trim().min(1).max(255);

export const CvUploadRequest = z.object({
  fileName: CvFileName,
  size: z.number().int().positive().max(MAX_CV_BYTES),
});
export type CvUploadRequest = z.infer<typeof CvUploadRequest>;

/** Where to PUT the file: straight to the bucket, never through the api. */
export const CvUploadResponse = z.object({ url: z.url(), contentType: z.string() });
export type CvUploadResponse = z.infer<typeof CvUploadResponse>;

export const CvUploadedRequest = z.object({ fileName: CvFileName });
export type CvUploadedRequest = z.infer<typeof CvUploadedRequest>;

/** The file name a pasted CV is stored under: there is no file to attach to a form. */
export const PASTED_CV_FILE_NAME = 'pasted.txt';

export const CvTextRequest = z.object({ text: z.string().trim().min(1).max(MAX_CV_TEXT_CHARS) });
export type CvTextRequest = z.infer<typeof CvTextRequest>;
