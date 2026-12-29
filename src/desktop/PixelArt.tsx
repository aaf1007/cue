import React from 'react';

// A 16-unit grid keeps the same silhouettes in the sidebar and the miniature theme previews.
const symbols = {
  video: <>
    <path fill="light-dark(#226bea, #3888ff)" d="M0 1h4v3h2V1h4v3h2V1h3v4H0zM0 6h14v8h-1v1H1v-1H0z" />
    <path fill="white" d="M6 8h2v1h2v1h1v1H9v1H7v1H6z" />
  </>,
  library: <path fill="light-dark(#8054db, #a57bff)" d="M2 1h6v1h1v1h5v1h1v2H1V2h1zM2 7h14v4h-1v2h-1v1h-1v1H2v-1H1V8h1z" />,
  looks: <>
    <path fill="light-dark(#df357d, #fa529c)" d="M5 1h6v1h2v1h1v1h1v2h1v3h-1v1h-1v1H9v2h1v2H9v1H5v-1H3v-1H2v-1H1v-2H0V6h1V4h1V3h1V2h2z" />
    <path fill="white" d="M5 3h1v1h1v1H6v1H5V5H4V4h1zM10 4h1v1h1v1h-1v1h-1V6H9V5h1zM2 7h1v1h1v1H3v1H2V9H1V8h1zM4 12h1v1h1v1H5v1H4v-1H3v-1h1z" />
  </>,
  skills: <path fill="light-dark(#079458, #26ce82)" d="M10 1h2v2h2v1h-2v2h-2V4H8V3h2zM4 2h1v2h1v2h1v1h1v1h1v1H7v1H6v2H5v2H4v-2H3v-2H2V9H0V8h1V7h1V6h1V4h1zM11 9h1v2h2v1h1v1h-2v1h-1v2h-1v-2h-1v-1H8v-1h1v-1h2z" />,
  project: <path fill="light-dark(#cb680e, #ff993f)" fillRule="evenodd" d="M2 1h6v1h1v1h6v11h-1v1H2v-1H1V2h1zM2 6v7h12V6z" />,
};

export function PixelIcon({name, size = 25}: {name: keyof typeof symbols; size?: number}): React.ReactElement {
  return <svg aria-hidden="true" width={size} height={size} viewBox="0 0 16 16" shapeRendering="crispEdges" stroke="none">
    {symbols[name]}
  </svg>;
}

export function PixelCamera(): React.ReactElement {
  return <svg aria-hidden="true" viewBox="0 0 25 22" shapeRendering="crispEdges" fill="none">
    <path fill="#162f91" d="M6 3h4v1h1v1h1v4H4V5h1V4h1z M14 2h4v1h1v1h1v4h-1v1h-7V4h1V3h1z M6 18h3v3H5v-2h1zm8 0h3v1h2v2h-5zM17 10h3V9h2V8h2v10h-2v-1h-2v-1h-3z" />
    <path fill="#286df8" d="M6 2h4v1h1v1h1v3h-1v1h-1v1H6V8H5V7H4V4h1V3h1zM14 1h4v1h1v1h1v4h-1v1h-1v1h-4V8h-1V7h-1V3h1V2h1z M4 8h13v1h1v9h-1v1H4v-1H3v-2H2v-5h1V9h1z" />
    <path fill="#a5e3ff" d="M7 4h2v1h1v1H9v1H7V6H6V5h1zm8-1h2v1h1v2h-1v1h-2V6h-1V4h1z M4 9h12v1H4z" />
    <path fill="white" d="M7 12h2v4H7zm6 0h2v4h-2z" />
    <path fill="#183eb1" d="M3 17h1v1h13v1H4v-1H3z" />
  </svg>;
}
