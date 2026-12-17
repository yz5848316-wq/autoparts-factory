// Local adapter boundary. No credentials, network calls or posting privileges.
export const enabled=false
export async function suggest({task,input,context}){
 if(!['order','classification','reconcile','preferences'].includes(task))throw Error('未知任务')
 // Future provider returns {suggestions:[{sourceIndex,candidates,confidence}],warnings:[]}
 return {enabled,suggestions:[],warnings:['AI 未启用，仅支持本地规则和人工核对']}
}
