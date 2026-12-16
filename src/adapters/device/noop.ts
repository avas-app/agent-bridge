const inert = (name: string) => ({ name, deliver: () => 0 })

export const deviceTools = () => ({})
export const emitterPlugin = (name: string) => inert(name)
export const expoEventPlugin = (name: string) => inert(name)
export const promisePlugin = ({ name }: { name: string }) => inert(name)
export const otpAutofillPlugin = inert('@avasapp/react-native-otp-autofill')
export const defaultSmsPlugins: ReturnType<typeof inert>[] = []
