import { ImageResponse } from "next/og";

export const size = { width: 180, height: 180 };
export const contentType = "image/png";

export default function AppleIcon() {
  return new ImageResponse(
    (
      <svg xmlns="http://www.w3.org/2000/svg" width="180" height="180" viewBox="0 0 64 64">
        <rect x="2" y="2" width="60" height="60" rx="11" fill="#050b09" stroke="#20d9a0" strokeWidth="2.5"/>
        <path d="M18 50V14h17.5c10.2 0 16.5 5.7 16.5 14.5S45.7 43 35.5 43H28v7H18Zm10-16h7.2c4.8 0 7.4-1.9 7.4-5.5S40 23 35.2 23H28v11Z" fill="#20d9a0"/>
      </svg>
    ),
    size,
  );
}
