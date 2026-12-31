// per build: bundle the profile seed and the app's own command resolvers from that checkout
const [,,name,root]=process.argv,p=require('path')
require(p.join(root,'node_modules/esbuild')).buildSync({stdin:{resolveDir:root,contents:"export {getE2ECompletedOnboardingProfile} from './tests/e2e/desktop/electron-fixtures/e2e-completed-onboarding-profile';export {resolveCodexCommand,resolveCodexCommandAsync,resolveClaudeCommand} from './src/main/codex-cli/command'"},bundle:true,platform:'node',packages:'external',outfile:p.join(root,'qa-fixture.cjs')})
console.log('fixture',name)
