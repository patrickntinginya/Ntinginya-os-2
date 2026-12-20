import { isNativePlatform } from '../lib/platform'

async function getRuntime() {
  return import('./runtime')
}

export async function getJarvisLaunchableApps() {
  if (!isNativePlatform()) {
    throw new Error('App discovery is available on Android only.')
  }

  const runtime = await getRuntime()
  return runtime.getJarvisLaunchableAppsNative()
}

export async function launchJarvisApp(packageName) {
  if (!isNativePlatform()) {
    throw new Error('App launching is available on Android only.')
  }

  if (typeof packageName !== 'string' || !packageName.trim()) {
    throw new Error('A valid app package name is required.')
  }

  const runtime = await getRuntime()
  return runtime.launchJarvisAppNative(packageName)
}
