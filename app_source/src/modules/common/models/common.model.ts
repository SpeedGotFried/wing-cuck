;
export namespace NsContent {
  export interface IAgendaData {
    agendaStatus: number
    agendaURL?: string
    agenda_id: number
    message: string
    recording_url?: string | string[]
    resource_id: string
    start_datetime?: string
    end_datetime?: string
  }
  export interface IContinueLearningData {
    userId: string
    contextPathId: string
    resourceId: string
    contextType: null | string
    resumeData: { type: string; value: any }
    contextFullPath: string[]
    identifier: string
    mimeType: EMimeTypes
    data: any
  }

  export interface IContent extends IContentMeta {
    children: IContent[]
  }

  export interface ILearningJourney extends IContentMeta {
    children: {
      [key: string]: IContent[]
    }
  }

  export interface IContentMeta {
    downloadedVersion?: string
    platform?: any
    addedOn: string
    allowDownload: boolean
    additionalResourceConfig?: string
    appIcon: string
    startDate?: string
    endDate?: string
    eventStatus?: string
    appIconLarge?: string
    artifactUrl: string
    averageRating?: any
    body?: string
    certificationList?: IRelatedContentMeta[]
    certificationStatus?: TCertificationStatus
    certificationSubmissionDate?: string
    certificationUrl: string
    childrenClassifiers?: string[]
    clients?: IClient[]
    collections?: IContent[]
    collectionData?: {
      collectionId: string
      collectionType: string
      learningJourneyId?: string
    }
    complexityLevel: string
    contentId: string
    contentType: EContentTypes
    contentUrlAtSource: string
    creatorContacts: ICreator[]
    creatorDetails: ICreator[]
    curatedTags: string[]
    description: string
    displayContentType: EDisplayContentTypes // For UI
    displayedContentType: {
      displayName: 'Resource Type' | 'Category Type' | 'Content Type'
      fieldName: 'resourceType' | 'categoryType' | 'contentType'
    }
    downloadUrl?: string
    dpAgreementWithSource?: boolean
    duration: number
    enablementDate?: string
    exclusiveContent?: string
    expiryDate?: string
    equivalentCertifications?: IRelatedContentMeta[]
    generateCompletionCertificate?: boolean
    hierarchyIdOrder: string[]
    hasAccess: boolean
    hasAssessment?: string
    idealScreenSize?: string
    identifier: string
    introductoryVideo?: string
    introductoryVideoIcon?: string
    learningTrack?: string
    isExternal: boolean
    isIframeSupported: 'Yes' | 'No' | 'Maybe'
    isInIntranet?: boolean
    jobProfile?: string[]
    keywords?: string[]
    kArtifacts?: IRelatedContentMeta[]
    lastUpdatedOn: string
    learningMode?: TLearningMode
    learningObjective: string
    labels?: string[]
    locale?: string
    hasTranslations?: { identifier: string; locale: string; status?: string }[]
    isTranslationOf?: { identifier: string; locale: string; status?: string }[]
    me_totalSessionsCount: number
    mediaType: string
    mimeType: EMimeTypes
    minLexVersion?: string
    msArtifactDetails?: IMSArtifactDetails
    mode?: ETagType
    name: string
    nextCertificationAttemptDate?: string
    passPercentage?: number
    playgroundInstructions?: string
    playgroundResources?: IResourcePlayground[]
    postContents?: IPrePostContent[]
    preContents?: IPrePostContent[]
    preRequisites: string
    preSurvey?: ISurveyDetails[]
    postSurvey?: ISurveyDetails[]
    preSurveyUIIds?: string[] // For UI
    postSurveyUIIds?: string[] // For UI
    instructorLedSessionId?: string // For UI
    price?: {
      currency: string
      value: number
    }
    resultUrl?: string
    skava?: {
      price?: {
        currency: string
        value: number
      }
    }
    proctorUrl?: string
    progressMeta?: progressMeta
    progress?: number
    productId?: string
    productsPartOf?: string[]
    subscriptionIds?: string[]
    certificationProgress?: ICertificationProgress
    publishedOn: string
    lastPublishedOn: string
    recentCertificationAttemptScore?: number
    recommendationReasons?: string[]
    region?: string[]
    registrationUrl?: string
    registrationInstructions?: string
    resourceCategory?: string[]
    resourceType: string
    size?: number
    skills: ISkill[]
    spriteUrl?: string
    softwareRequirements?: IResourceDetail[]
    sourceName: string
    sourceShortName: string
    sourceIconUrl?: string
    sourceUrl?: string
    ssoEnabled?: boolean
    status:
      | 'Draft'
      | 'InReview'
      | 'QualityReview'
      | 'Reviewed'
      | 'Processing'
      | 'Live'
      | 'Deleted'
      | 'MarkedForDeletion'
      | 'Expired'
      | 'Unpublished'
      | 'Cancelled'
    subTitle?: string
    subTitles?: ISubtitle[]
    studyMaterials?: IRelatedContentMeta[]
    systemRequirements?: string[]
    tags: ITag[]
    topics: IContentTopic[]
    totalLikes?: { [key: string]: number }
    totalRating?: number
    track: ITrack[]
    uniqueLearners?: number
    views?: number
    reason?: string // required for Knowledge board
    trainingLHubCount?: number // for LHub trainings
    verifiers?: {
      // required for External Certifications
      name: string
      email: string
      id: string
    }[]
    references?: { url: string; title: string }[]
    resumePage?: number // For player WebModule in UI
    [key: string]: any
    isCardFlipped?: boolean

    customDateField1: string
    customDateField2: string
    customDateField3: string
    customBooleanField1: boolean
    customKeywordField1: string
    customKeywordField2: string
    customKeywordField3: string
    customKeywordField4: string
    customKeywordField5: string
    customTextField1: string
    customTextField2: string
    customTextField3: string
    customTextField4: string

    stakeholders?: {
      subjectMatterExpert?: ICreator[]
      contentContact?: string[]
      surveyResultViewers?: ICreator[] //custom variable for IAP contents
    }
  }
  export interface IContentMinimal {
    appIcon: string
    artifactUrl: string
    complexityLevel: string
    contentType: EContentTypes
    description: string
    displayContentType?: EDisplayContentTypes
    duration: number
    identifier: string
    hasAccess?: boolean
    isInIntranet?: boolean
    learningMode?: TLearningMode
    mimeType: EMimeTypes
    name: string
    creatorDetails: ICreator[]
    creatorContacts: ICreator[]
    resourceType?: string
    totalRating?: number
    status?: string
  }

  export interface IRatingRespone {
    ratings: { [key: string]: IRating }
    config: IRatingConfig
  }
  export interface IRatingConfig {
    level: string
    minimum_progress: number
    change_enabled: boolean
  }

  export interface IRating {
    averageRating: number
    ratingCount: number
    details?: {
      rating: number
      count: number
    }[]
  }

  export interface IUserRatingResponse {
    data: {
      content_id: string
      rating: number
    }[]
  }

  export interface ICollectionHierarchyResponse {
    data: IContent
    hasMore: boolean
    totalContents: number
  }

  export interface IRelatedContentMeta {
    identifier: string
    name: string
  }
  export interface IPostAssessment {
    userId: string
    contentId: string
    post_assessment: boolean
    sessionId: string | null
  }
  export interface IPostAssessmentV2 {
    event_id: string
    survey_id: string
    allow_feedback: boolean
    feedback_data: {
      user_id: string
      event_id: string
      survey_id: string
      responded: boolean
      respondedOn: string
    }[]
    feedback_given: boolean
    allow_assessment: boolean
    survey_contest_id: string
  }

  export type TCertificationStatus = 'ongoing' | 'passed' | 'canAttempt' | 'cannotAttempt'
  export type TLearningMode = 'Self-Paced' | 'Instructor-Led' | 'Open' | 'Closed'

  export interface progressMeta {
    status: 'open' | 'started' | 'completed'
    allowMarkAsComplete: boolean
    markAsCompleteReason: string
    progressSupported: boolean
    progress: number | null
    hasMultipleCompletions: boolean
    recalculateSupported: boolean
    hierarchyProcessing: 'sync' | 'async'

    preContentsNotCompleted?: IPreRequisiteContentUnit[]
  }

  export interface ICertificationProgress {
    contentEligible: boolean
    userEligible: boolean
    showMessage: boolean
    reason?: string
    certificateURL: string | null
  }

  export interface ITag {
    id: string
    type: string
    value: string
  }
  export interface IMSArtifactDetails {
    channelId: string
    videoId: string
  }
  export interface IClient {
    displayName: string
    id: string
    name: string
  }
  export interface ISubtitle {
    srclang: string
    label: string
    url: string
    createdOn?: string
    isAIGenerated?: boolean
    isAIGeneratedAndReviewed?: boolean
  }
  export interface IPrePostContent {
    identifier: string
    name: string
  }
  export interface IResourceDetail {
    title?: string
    url?: string
  }
  export interface IResourcePlayground {
    appIcon: string
    artifactUrl: string
    identifier: string
    name: string
  }
  export interface ITrack {
    id: string
    name: string
    status: string
    visibility: string
  }
  export interface ISkill {
    identifier: string
    category: string
    skill: string
    name: string
  }
  export interface ICreator {
    id: string
    name: string
    email: string
  }
  export interface IContentTopic {
    identifier: string
    name: string
  }
  // API Based

  export interface IContact {
    id: string
    name: string
    email: string
  }

  export interface IViewerContinueLearningRequest {
    userId: string
    contextPathId: string
    resourceId: string
    resumeData: { type: string; value: any }
    nextResourceId?: string
    contextType: string | null
    contextFullPath: string[]
  }

  export interface IViewCount {
    content_views: {
      content_id: string
      views: number
      users: number
    }[]
  }

  export interface IViewCountObj {
    content_views: {
      [identifier: string]: number
    }
    user_view: {
      [identifier: string]: number
    }
  }
  export enum ECategoryTypes {
    E_LEARNING = 'E-Learning',
    LEARNING_EVENTS_ONLINE = 'Learning Event - Online',
    LEARNING_EVENTS_CLASSROOM = 'Learning Event - Classroom',
    LEARNING_EVENTS = 'Learning Event',
    LEARNING_MEMBERSHIP = 'Learning Membership',
    LEARNING_JOURNEY = 'Learning Journey',
  }
  export enum EContentTypes {
    PROGRAM = 'Learning Path',
    CHANNEL = 'Channel',
    COURSE = 'Course',
    KNOWLEDGE_ARTIFACT = 'Knowledge Artifact',
    KNOWLEDGE_BOARD = 'Knowledge Board',
    LEARNING_JOURNEY = 'Learning Journey',
    LEARNING_JOURNEYS = 'Learning Journeys',
    BLENDED_LEARNING = 'Blended Learning',
    MODULE = 'Collection',
    RESOURCE = 'Resource',
    SURVEY = 'Survey',
    CERTIFICATION = 'Certification',
    SESSION = 'Session',
    EVENT = 'Event',
    BUNDLE = 'Catalog',
    PLAYLIST = 'Playlist',
    VIDEO_BYTES = 'Video Bytes',
    LIBRARY_BOOK = 'Library Book',
    JOURNEY_PATH = 'JourneyPath',
    SET = 'Set',
  }
  export enum EMiscPlayerSupportedCollectionTypes {
    PLAYLIST = 'Playlist',
  }
  export const PLAYER_SUPPORTED_COLLECTION_TYPES: string[] = [
    EContentTypes.COURSE,
    EContentTypes.MODULE,
    EContentTypes.PROGRAM,
    EMiscPlayerSupportedCollectionTypes.PLAYLIST,
    EContentTypes.LEARNING_JOURNEY,
  ]
  export const KB_SUPPORTED_CONTENT_TYPES: EContentTypes[] = [
    EContentTypes.COURSE,
    EContentTypes.MODULE,
    EContentTypes.PROGRAM,
    EContentTypes.RESOURCE,
    EContentTypes.CHANNEL,
    EContentTypes.LEARNING_JOURNEY,
    EContentTypes.CERTIFICATION,
    EContentTypes.BLENDED_LEARNING,
    EContentTypes.KNOWLEDGE_ARTIFACT,
    EContentTypes.CERTIFICATION,
  ]
  export const PLAYLIST_SUPPORTED_CONTENT_TYPES: EContentTypes[] = [
    EContentTypes.COURSE,
    EContentTypes.MODULE,
    EContentTypes.PROGRAM,
    EContentTypes.RESOURCE,
  ]
  export enum EMimeTypes {
    ASSESSMENT = '@wingspan/assessment',
    EXTERNAL_ASSESMENT = 'external/assessment',
    COLLECTION = 'application/vnd.ekstep.content-collection',
    HTML = 'application/html',
    ILP_FP = 'application/ilpfp',
    IAP = 'application/iap-assessment',
    IAP_ASSIGNMENT = 'application/iap-assignment',
    IAP_UPLOAD_ASSESSMENT = 'application/iap-template-assessment',
    IAP_SQL = 'application/iap-sql',
    M4A = 'audio/m4a',
    MP3 = 'audio/mpeg',
    MP4 = 'video/mp4',
    M3U8 = 'application/x-mpegURL',
    INTERACTION = 'video/interactive',
    PDF = 'application/pdf',
    QUIZ = 'application/quiz',
    DRAG_DROP = 'application/drag-drop',
    HTML_PICKER = 'application/htmlpicker',
    WEB_MODULE = 'application/web-module',
    WEB_MODULE_EXERCISE = 'application/web-module-exercise',
    YOUTUBE = 'video/x-youtube',
    HANDS_ON = 'application/integrated-hands-on',
    RDBMS_HANDS_ON = 'application/rdbms',
    CLASS_DIAGRAM = 'application/class-diagram',
    CHANNEL = 'application/channel',
    COLLECTION_RESOURCE = 'resource/collection',
    SCORM = 'application/scorm',
    WS_SCORM = '@wingspan/scorm',
    SURVEY = 'application/survey',
    WS_CERTIFICATION = '@wingspan/certification',
    WS_IAPCERTIFICATION = '@wingspan/iap-certification',
    WS_ADAPTIVE = '@wingspan/adaptive',
    // Added on UI Only
    CERTIFICATION = 'application/certification',
    PLAYLIST = 'application/playlist',

    DNS = 'application/dns',
    UNKNOWN = 'application/unknown',
  }
  export enum EDisplayContentTypes {
    ASSESSMENT = 'ASSESSMENT',
    AUDIO = 'AUDIO',
    CERTIFICATION = 'CERTIFICATION',
    CHANNEL = 'Channel',
    CLASS_DIAGRAM = 'CLASS_DIAGRAM',
    COURSE = 'COURSE',
    DEFAULT = 'DEFAULT',
    DRAG_DROP = 'DRAG_DROP',
    EXTERNAL_CERTIFICATION = 'EXTERNAL_CERTIFICATION',
    EXTERNAL_COURSE = 'EXTERNAL_COURSE',
    GOALS = 'GOALS',
    HANDS_ON = 'HANDS_ON',
    IAP = 'IAP',
    INSTRUCTOR_LED = 'INSTRUCTOR_LED',
    INTERACTIVE_VIDEO = 'INTERACTIVE_VIDEO',
    KNOWLEDGE_ARTIFACT = 'KNOWLEDGE_ARTIFACT',
    MODULE = 'MODULE',
    PDF = 'PDF',
    PLAYLIST = 'PLAYLIST',
    PROGRAM = 'PROGRAM',
    QUIZ = 'QUIZ',
    RESOURCE = 'RESOURCE',
    RDBMS_HANDS_ON = 'RDBMS_HANDS_ON',
    VIDEO = 'VIDEO',
    WEB_MODULE = 'WEB_MODULE',
    WEB_PAGE = 'WEB_PAGE',
    YOUTUBE = 'YOUTUBE',
    KNOWLEDGE_BOARD = 'Knowledge Board',
    LEARNING_JOURNEY = 'Learning Journey',
    LEARNING_JOURNEYS = 'Learning Journeys',
    BLENDED_LEARNING = 'Blended Learning',
  }
  // for UI
  export enum EFilterCategory {
    ALL = 'ALL',
    LEARN = 'LEARN',
    PRACTICE = 'PRACTICE',
    ASSESS = 'ASSESS',
  }

  // for UI
  export enum ETagType {
    NEWLY_ADDED = 'NEWLY ADDED',
  }

  export interface IAddToCart {
    identifier: string
    price: number
    quantity: number
  }
  export interface IContentParentMultiple {
    [key: string]: IContentParentUnit
  }

  export interface IContentParentUnit {
    collections: IContentParentUnit[]
    identifier: string
  }

  export interface IPreRequisiteContents {
    preContentsNotCompleted: IPreRequisiteContentUnit[]
  }

  export interface ISurveyDetails {
    identifier: string
    name: string
    mandatory: boolean
    url?: string
    submittedOn?: number
    completion?: number
  }

  export interface IPreRequisiteContentUnit {
    content_id: string
    name: string
    progress: number
  }

  export interface IPaginatedApiResponse {
    contents: IContent[]
    hasMore?: boolean
    pageState?: string
    totalHits?: number
  }
}
export interface IUserProfile {
  authorization_code?: string
  authorized_by?: string
  contact_phone_number_personal?: string
  channel_partner?: string
  dealer_code?: string
  dealer_group_code?: string
  department_name?: string
  dos_required?: boolean
  email?: string
  first_name?: string
  is_authorized?: boolean
  is_manager?: boolean
  is_minor?: boolean
  is_active?: boolean
  account_expiry_date?: string
  is_investor?: boolean
  job_title?: string
  last_name?: string
  manager_id?: string
  manager_source_id?: string
  market?: string
  market_group?: string
  org?: string
  organization_location_country?: string
  persona_type?: string
  region?: string
  residence_address_line1?: string
  residence_address_line2?: string
  residence_city?: string
  residence_country?: string
  residence_district?: string
  residence_state?: string
  residence_zipcode?: string
  resume_url?: string
  role?: string
  source_id?: string
  source_profile_picture?: string
  tags?: string[]
  time_inserted?: string
  unit_name?: string
  upload_status?: { [key: string]: any }
  user_type?: string
  userId: string
  userName?: string
  wid: string
  country?: string
  is_company_manager?: boolean

  root_org?: string
}

export interface IAccessPaths {
  [key: string]: string[]
}

export interface DownloadStatusToBeShared {
  [key: string]: {
    progress: number
    content?: NsContent.IContent
    status: string
    children?: { [key: string]: NsContent.IContent }
    isChildOf?: string
    expectedDownloadTime?: number
    downloadSpeed?: string
    childrenDownloadStatus?: childrenResourcesDownloadStatus
  }
}

export interface childrenResourcesDownloadStatus {
  downloadable: number
  failed: number
  downloaded: number
}
export enum DownloadStatus {
  COMPLETED = 'COMPLETED',
  IN_PROGRESS = 'IN_PROGRESS',
  FAILED = 'FAILED',
  CANCELLED = 'CANCELLED',
  PAUSED = 'PAUSED',
  PARTIALLY_COMPLETED = 'PARTIALLY_COMPLETED',
  IN_QUEUE = 'IN_QUEUE',
  ENCRYPTING = 'ENCRYPTING',
}

export namespace NsPlayList {
  export interface Playlist {
    createdOn: number
    lastUpdatedOn: number
    playlistTitle: string
    resourceIds: string[]
    visibility: string
    playlistType: string
    org: string
    user: {
      email: string
      name: string
      userId: string
    }
    resource_ids: NsContent.IContent[]

    //custom variable
    contentType: NsContent.EContentTypes.PLAYLIST
    children: NsContent.IContent[]
    identifier: string
    playlist_id: string
    appIcon?: string
    name?: string

    //custom variable to identify at which version content is downloaded
    downloadedVersion?: string
  }
}

export namespace NsApp {
  export enum Source {
    WINGSPAN = 'WINGSPAN',
  }

  export interface Tenant {
    url: string
    source?: string
    code: string
    subdomain?: string
  }
