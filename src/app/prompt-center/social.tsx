/** 社交信息独立进入原生路由栈，时刻与邮件注入开关由 Prompting 管理。 */
import PromptCenterRouteContent from '@host/navigation/PromptCenterRouteContent';

export default function SocialInformationRoute() {
  return <PromptCenterRouteContent page={{ kind: 'social' }} />;
}
