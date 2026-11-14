import { StrictMode } from 'react';
//StrictMode is a development tool that helps detect certain problems in your React code.
// Think of it as a code checker that helps catch mistakes while you're building
import { createRoot } from 'react-dom/client';
//DOM stands for Document Object Model, which is a tree-like structure representing the HTML elements of a web page,
//  allowing scripts to dynamically access and update content.  
//createRoot() creates a React root attached to an HTML element. That root is where React manages the rendered interface.
// The ReactDOM library serves as the bridge that connects React components to the real DOM, handling the final rendering and updates in the browser.
import App from './App';
import './index.css';

createRoot(document.getElementById('root')!).render(
  //document represents the current HTML document in the browser.
  //getElementById('root') searches the HTML for an element whose ID is root.
  <StrictMode>
    <App />      {/*  <StrictMode> opens the wrapper. 
                    <App /> renders your main application component. 
                </StrictMode> closes the wrapper.*/}
  </StrictMode>
  //The ! is a non-null assertion operator, telling TypeScript "I promise this value will not be null or undefined."
  //It's used here because getElementById can return null if no element with that ID is found in the HTML.
  //It tells TypeScript to treat the value as non-null
);
