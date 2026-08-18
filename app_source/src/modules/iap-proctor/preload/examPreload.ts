;
/**
 * Preload script for exam WebContentsView
 * This runs in the exam window context and initializes the exam API interceptor
 */

import { initializeExamStartAPIInterceptor } from "./examAPIInterceptor";

console.log("[ExamPreload] Loading exam preload script");

// Initialize exam start API interceptor
// This will intercept fetch calls and detect exam start API
initializeExamStartAPIInterceptor();

console.log("[ExamPreload] Exam preload initialized")