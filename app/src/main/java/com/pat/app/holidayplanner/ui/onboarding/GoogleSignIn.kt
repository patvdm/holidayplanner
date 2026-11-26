package com.pat.app.holidayplanner.ui.onboarding

import android.content.Context
import android.util.Log
import androidx.credentials.CredentialManager
import androidx.credentials.CustomCredential
import androidx.credentials.GetCredentialRequest
import androidx.credentials.exceptions.GetCredentialCancellationException
import androidx.credentials.exceptions.GetCredentialException
import com.google.android.libraries.identity.googleid.GetSignInWithGoogleOption
import com.google.android.libraries.identity.googleid.GoogleIdTokenCredential
import com.google.android.libraries.identity.googleid.GoogleIdTokenParsingException
import com.pat.app.holidayplanner.BuildConfig

private const val TAG = "GoogleSignIn"

/** Google turned this copy of the app away after an account was picked; [message] has its status. */
class SignInRefusedException(message: String, cause: Throwable) : Exception(message, cause)

/**
 * Shows Google's own account sheet and returns the ID token it hands back, which the backend then
 * checks. Null when the person closed the sheet without choosing, which is not an error.
 * [context] must be the activity, since the sheet is shown on top of it.
 */
suspend fun requestGoogleIdToken(context: Context): Result<String?> = try {
    val option = GetSignInWithGoogleOption.Builder(BuildConfig.GOOGLE_CLIENT_ID).build()
    val request = GetCredentialRequest.Builder().addCredentialOption(option).build()
    val credential = CredentialManager.create(context).getCredential(context, request).credential
    if (credential is CustomCredential && credential.type == GoogleIdTokenCredential.TYPE_GOOGLE_ID_TOKEN_CREDENTIAL) {
        Result.success(GoogleIdTokenCredential.createFrom(credential.data).idToken)
    } else {
        Result.failure(IllegalStateException("Google answered with something other than a sign-in"))
    }
} catch (e: GetCredentialCancellationException) {
    // Google also reports a refused app (package + signing key not registered as an OAuth client)
    // as a cancellation, with a status code such as "[16] Account reauth failed.", right after the
    // person picked an account. Only a message without a status code is a real close.
    if (e.message?.trimStart()?.startsWith("[") == true) {
        Log.w(TAG, "Google refused the sign-in", e)
        Result.failure(SignInRefusedException(e.message.orEmpty(), e))
    } else {
        Log.d(TAG, "the account sheet was closed", e)
        Result.success(null)
    }
} catch (e: GetCredentialException) {
    Result.failure(e)
} catch (e: GoogleIdTokenParsingException) {
    Result.failure(e)
}
