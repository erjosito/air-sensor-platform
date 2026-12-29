import { InteractionRequiredAuthError, PublicClientApplication } from '@azure/msal-browser'

export function createAuth(clientId: string) {
  return new PublicClientApplication({
    auth: { clientId, authority: 'https://login.microsoftonline.com/consumers', redirectUri: window.location.origin + '/' },
    cache: { cacheLocation: 'sessionStorage' },
  })
}

export async function accessToken(auth: PublicClientApplication, scopes: string[]): Promise<string | null> {
  const account = auth.getActiveAccount() ?? auth.getAllAccounts()[0]
  if (!account) return null
  auth.setActiveAccount(account)
  try {
    return (await auth.acquireTokenSilent({ account, scopes })).accessToken
  } catch (error) {
    if (error instanceof InteractionRequiredAuthError) {
      await auth.acquireTokenRedirect({ account, scopes })
      return null
    }
    throw error
  }
}
