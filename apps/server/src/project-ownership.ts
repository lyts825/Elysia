/**
 * 新旧运行投影共用项目归属判定，显式 null 表示无项目，缺失或损坏的字段表示归属未知。
 * EN: Resolve current and legacy run membership. Explicit null means unassigned, missing or invalid fields mean unknown.
 */
export const runProjectId = (data: string) =>
  `CASE WHEN json_valid(${data}) THEN COALESCE(json_extract(${data},'$.readModel.projectId'),json_extract(${data},'$.projectId')) END`;

export function runProjectKnown(data: string) {
  const project = runProjectId(data);
  return `CASE WHEN json_valid(${data}) THEN CASE WHEN ${project} IS NULL THEN
    json_type(${data},'$.readModel.projectId') IS 'null' OR json_type(${data},'$.projectId') IS 'null'
    ELSE typeof(${project})='text' AND length(${project})=36
      AND substr(${project},9,1)='-' AND substr(${project},14,1)='-'
      AND substr(${project},19,1)='-' AND substr(${project},24,1)='-'
      AND length(replace(${project},'-',''))=32
      AND lower(replace(${project},'-','')) NOT GLOB '*[^0-9a-f]*' END ELSE 0 END`;
}
